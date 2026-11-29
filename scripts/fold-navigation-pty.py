#!/usr/bin/env python3
"""Black-box keyboard fold navigation in Pi 1.6.1's real fullscreen TUI.

Usage: python3 fold-navigation-pty.py SDK_ROOT FEATURE_CHECKOUT [--baseline]
SDK_ROOT is the installed pi-monorepo package (contains dist/cli.js).
--baseline checks fixture wiring, mouse folds, resize, and native Ctrl+O only.
"""

import argparse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import subprocess
from tempfile import TemporaryDirectory
from threading import Event, Thread
import time
import uuid


TURNS = 16
DRAFT = 'unsubmitted fold navigation draft'
OLDER = b'\x1b[75;6u'  # Ctrl+Shift+K (uppercase codepoint as sent by tmux/terminal)
NEWER = b'\x1b[74;6u'  # Ctrl+Shift+J
TOGGLE = b'\x1b[13;6u'  # Ctrl+Shift+Enter; not ordinary Enter or Ctrl+O
SGR = re.compile(r'\x1b\[([\d;:]*)m')
GROUP = r'[▸▶▾] 2 calls'


class Provider(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        request = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        if 'STREAM_FIXTURE' not in str(request['messages'][-1]['content']):
            self.send_error(400, 'Unexpected prompt')
            return
        self.server.started.set()
        if not self.server.release.wait(10):
            self.send_error(500, 'Fixture did not navigate')
            return
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream')
        self.end_headers()
        for index in range(20):
            self.chunk({'role': 'assistant', 'content': f'fixture stream {index}\n\n'})
            time.sleep(.025)
        self.chunk({'content': 'STREAM_FINISHED'})
        self.chunk({}, 'stop')
        self.wfile.write(b'data: [DONE]\n\n')
        self.server.finished.set()

    def chunk(self, delta, reason=None):
        event = dict(id='stream-fixture', object='chat.completion.chunk', created=1, model='fixture',
                     choices=[dict(index=0, delta=delta, finish_reason=reason)])
        self.wfile.write(f'data: {json.dumps(event)}\n\n'.encode())
        self.wfile.flush()


def require(ok, label, detail=''):
    if not ok:
        raise AssertionError(f'{label}\n{detail}')


def seed_session(path, project):
    # Distinct turn durations identify visually identical outer headers without
    # needing their neighboring message on-screen. No tools actually execute.
    iso = '2026-01-02T00:00:00.000Z'
    entries = [dict(type='session', version=3, id=str(uuid.uuid4()), cwd=str(project), timestamp=iso)]
    parent = None
    usage = dict(input=1, output=1, cacheRead=0, cacheWrite=0, totalTokens=2,
                 cost=dict(input=0, output=0, cacheRead=0, cacheWrite=0, total=0))

    def append(kind, **fields):
        nonlocal parent
        ident = f'{len(entries):08x}'
        entries.append(dict(type=kind, id=ident, parentId=parent, timestamp=iso, **fields))
        parent = ident

    def text(value):
        return dict(type='text', text=value)

    def assistant(ts, content, stop):
        append('message', message=dict(role='assistant', api='openai-completions', provider='fold-fixture',
                                       model='fixture', usage=usage, stopReason=stop, timestamp=ts,
                                       durationMs=500, content=content))
        return f'assistant:{ts}:fold-fixture:fixture'

    for number in range(1, TURNS + 1):
        started = 1767312000000 + number * 60_000
        append('message', message=dict(role='user', content=f'HISTORY_PROMPT_{number:02}', timestamp=started))
        keys = [f'user:{started}::']
        calls = [dict(type='toolCall', id=f'call_{number:02}_{suffix}', name='read',
                      arguments=dict(path=f'file-{number:02}-{suffix}.txt')) for suffix in 'ab']
        keys.append(assistant(started + 100, calls, 'toolUse'))
        for index, (call, suffix) in enumerate(zip(calls, 'ab')):
            body = '\n'.join([f'fixture result line {i}' for i in range(1, 6)] + [tail(number, suffix)])
            append('message', message=dict(role='toolResult', toolCallId=call['id'], toolName='read',
                                           content=[text(body)], isError=False, timestamp=started + 700 + index))
            keys.append(f"tool:{call['id']}")
        ended = started + (30 + number) * 1000
        keys.append(assistant(ended - 500, [text(f'HISTORY_FINAL_{number:02}')], 'stop'))
        append('custom', customType='pi-tidy:turn',
               data=dict(keys=keys, startedAt=started, endedAt=ended, outcome='completed', toolMs=100))
    path.write_text(''.join(json.dumps(row) + '\n' for row in entries))


def tail(number, suffix):
    return f'READ_TAIL_{number:02}_{suffix}'


def header(number, glyph='[▸▶▾]'):
    return rf'{glyph} took {30 + number}s\b'


def sgr_cells(line):
    """Return visible characters and underline state, including SGR resets."""
    plain, underlined = [], []
    underline, offset = False, 0
    for match in SGR.finditer(line):
        chunk = line[offset:match.start()]
        plain.append(chunk)
        underlined.extend([underline] * len(chunk))
        params = iter(match[1].split(';'))
        for param in params:
            if param in ('38', '48', '58'):
                mode = next(params, '')
                for _ in range({'2': 3, '5': 1}.get(mode, 0)):
                    next(params, None)
            elif param in ('4', '24', '0', ''):
                underline = param == '4'
        offset = match.end()
    plain.append(line[offset:])
    underlined.extend([underline] * len(line[offset:]))
    return ''.join(plain), underlined


def highlighted(styled, pattern):
    for row in styled.splitlines():
        plain, underlined = sgr_cells(row)
        if any(all(underlined[match.start():match.end()]) for match in re.finditer(pattern, plain)):
            return True
    return False


def check_unselected_prefix(pane, pattern):
    styled = pane.tmux('capture-pane', '-ep')
    for row in styled.splitlines():
        plain, underlined = sgr_cells(row)
        match = re.search(pattern, plain)
        if match:
            require(not any(underlined[match.start():match.end()]), 'selection underlined the gutter', repr(row))
            return
    raise AssertionError(f'Fixture did not render gutter {pattern!r}:\n{styled}')


class Pane:
    def __init__(self, root, env):
        config = root / 'tmux.conf'
        config.write_text('set -g extended-keys on\n')
        self.argv = ['tmux', '-u', '-f', str(config), '-S', str(root / 'mux')]
        self.env = env

    def tmux(self, *args, check=True):
        proc = subprocess.run([*self.argv, *args], env=self.env, text=True, encoding='utf-8',
                              capture_output=True, timeout=5)
        if check:
            require(proc.returncode == 0, f'tmux {" ".join(args)} failed', proc.stderr)
        return proc.stdout

    def raw(self, packet):
        self.tmux('send-keys', '-H', *(f'{byte:02x}' for byte in packet))

    def click(self, screen, pattern):
        # With icons off these fixture labels and their preceding glyphs are
        # all single-cell characters, so the text column is the SGR column.
        for y, line in enumerate(screen.splitlines(), start=1):
            match = re.search(pattern, line)
            if match:
                for edge in 'Mm':
                    self.raw(f'\x1b[<0;{match.start() + 1};{y}{edge}'.encode())
                return
        raise AssertionError(f'Click target {pattern!r} is not on-screen:\n{screen}')

    def wait(self, label, test, *, timeout=5):
        end = time.monotonic() + timeout
        while time.monotonic() < end:
            styled = self.tmux('capture-pane', '-ep')
            screen = SGR.sub('', styled)
            if test(screen, styled):
                return screen
            time.sleep(.04)
        selected_rows = [repr(line) for line in styled.splitlines() if any(sgr_cells(line)[1])]
        raise AssertionError(f'{label}: timed out. Last pane:\n{screen.rstrip()}\nUnderlined rows: {selected_rows}')

    def expect(self, label, *patterns, absent=(), selected=None, draft=True):
        def matches(screen, styled):
            if draft and len(re.findall(rf'^ *{re.escape(DRAFT)} *$', screen, re.M)) != 1:
                return False
            return (all(re.search(p, screen) for p in patterns)
                    and not any(re.search(p, screen) for p in absent)
                    and (selected is None or highlighted(styled, selected)))
        return self.wait(label, matches)

    def settle(self):
        # For clamping checks the expected screen was already true before input;
        # give Pi time to consume and draw before polling it again.
        time.sleep(.20)


def mouse_and_global(pane):
    newest = header(TURNS, '▸')
    opened = header(TURNS, '▾')
    first = rf'file-{TURNS:02}-a\.txt'
    body_a, body_b = tail(TURNS, 'a'), tail(TURNS, 'b')
    screen = pane.expect('mouse: initially folded', newest, absent=(GROUP, body_a, body_b))
    pane.click(screen, newest)
    screen = pane.expect('mouse: turn opens without opening group', opened, r'[▸▶] 2 calls',
                         absent=(first, body_a, body_b))
    pane.click(screen, r'[▸▶] 2 calls')
    screen = pane.expect('mouse: group opens without opening either result', opened, r'▾ 2 calls', first,
                         absent=(body_a, body_b))
    pane.click(screen, first)
    screen = pane.expect('mouse: only first result opens', body_a, absent=(body_b,))
    pane.click(screen, first)
    screen = pane.expect('mouse: first result folds again', first, absent=(body_a, body_b))
    pane.click(screen, opened)
    pane.expect('mouse: closing parent hides descendants', header(TURNS, '[▸▶]'),
                absent=(GROUP, first, body_a, body_b))

    pane.tmux('resize-window', '-x', '76', '-y', '30')
    pane.expect('mouse: folded header survives narrower resize', header(TURNS, '[▸▶]'))
    require(pane.tmux('display-message', '-p', '#{pane_width}').strip() == '76', 'pane did not resize')
    global_toggle(pane)


def global_toggle(pane):
    body_a, body_b = tail(TURNS, 'a'), tail(TURNS, 'b')
    pane.tmux('send-keys', 'C-o', 'C-End')
    pane.expect('Ctrl+O still expands both tool results', r'Tool output: expanded', body_a, body_b)
    pane.tmux('send-keys', 'C-o', 'C-End')
    pane.expect('Ctrl+O still collapses the turn', r'Tool output: collapsed', header(TURNS, '[▸▶]'),
                absent=(GROUP, body_a, body_b))


def check_overlay(pane):
    # Submit only the local extension slash command before creating the draft.
    # Tidy's settings popup is a real fullscreen overlay over the transcript.
    pane.tmux('send-keys', '-l', '/tidy')
    pane.tmux('send-keys', 'Enter')
    pane.expect('Tidy settings overlay opened', r'tidy settings', r'collapseTurns', draft=False)
    for key in (OLDER, NEWER, TOGGLE):
        pane.raw(key)
    pane.settle()
    pane.expect('fold shortcuts do not close settings overlay', r'tidy settings', draft=False)
    pane.tmux('send-keys', 'Escape')
    newest = header(TURNS, '▸')
    pane.wait('overlay dismisses normally without selecting or toggling transcript',
              lambda s, styled: 'tidy settings' not in s and re.search(newest, s)
              and not highlighted(styled, header(TURNS)))


def keyboard(pane):
    newest, oldest = header(TURNS), header(1)
    first, second = (rf'file-{TURNS:02}-{suffix}\.txt' for suffix in 'ab')
    body_a, body_b = tail(TURNS, 'a'), tail(TURNS, 'b')
    pane.expect('oldest target starts offscreen', newest, absent=(oldest,))
    pane.raw(TOGGLE)
    pane.settle()
    pane.expect('toggle without selection leaves fold and draft alone', header(TURNS, '▸'), absent=(GROUP,))
    pane.raw(OLDER)
    pane.expect('Ctrl+Shift+K selects newest turn', selected=newest)
    pane.raw(NEWER)
    pane.settle()
    pane.expect('newer boundary clamps at newest turn', selected=newest)
    # Walk every target in both directions. The oldest is not in the initial
    # fullscreen viewport, so its underlined header there also proves reveal.
    for key, turns in ((OLDER, range(TURNS - 1, 0, -1)), (NEWER, range(2, TURNS + 1))):
        for number in turns:
            pane.raw(key)
            screen = pane.expect(f'navigate to turn {number} with its prompt',
                                 f'HISTORY_PROMPT_{number:02}', selected=header(number))
            rows = screen.splitlines()
            fold_row = next(i for i, row in enumerate(rows) if re.search(header(number), row))
            require(fold_row >= 4, 'turn navigation should leave four preceding rows visible', screen)
            if number == 1:
                pane.raw(OLDER)
                pane.settle()
                pane.expect('older boundary clamps at oldest turn', selected=oldest)

    pane.raw(TOGGLE)
    pane.expect('keyboard opens turn and retains its selected header', selected=header(TURNS, '▾'))
    pane.raw(NEWER)
    pane.expect('navigate to still-folded nested group', selected=r'[▸▶] 2 calls')
    check_unselected_prefix(pane, r'^│\s*(?=[▸▶] 2 calls)')
    pane.raw(TOGGLE)
    pane.expect('keyboard opens group and retains its selected header', selected=r'▾ 2 calls')
    pane.raw(TOGGLE + NEWER + TOGGLE)
    pane.expect('rapid close, next, reopen does not toggle a stale child', selected=r'▾ 2 calls',
                absent=(body_a, body_b))
    pane.raw(NEWER)
    pane.expect('navigate to first nested result', selected=first)
    check_unselected_prefix(pane, rf'^[ │┃├└┼┬]+(?=.*{first})')
    pane.tmux('send-keys', 'C-End')
    pane.expect('both results start folded', first, second, selected=first, absent=(body_a, body_b))
    pane.raw(TOGGLE)
    pane.expect('keyboard retains selected result header when opening it', selected=first)

    pane.tmux('resize-window', '-x', '76', '-y', '30')
    require(pane.tmux('display-message', '-p', '#{pane_width}').strip() == '76', 'pane did not resize')
    pane.expect('same result header remains selected after resize', selected=first)
    # Reveal the bottom before comparing bodies: keyboard navigation promises
    # to reveal the selected *header*, not the potentially much longer body.
    pane.tmux('send-keys', 'C-End')
    pane.expect('keyboard opened only selected result', body_a, selected=first, absent=(body_b,))
    pane.raw(TOGGLE)
    pane.expect('keyboard closes selected result', selected=first, absent=(body_a, body_b))
    pane.raw(NEWER)
    pane.expect('navigate to sibling result', selected=second)
    pane.raw(OLDER)
    screen = pane.expect('navigate back to first result', selected=first)
    pane.click(screen, first)
    screen = pane.expect('mouse opens the same result after keyboard close', body_a, absent=(body_b,))
    pane.click(screen, first)
    pane.expect('mouse closes the same result', first, absent=(body_a, body_b))

    screen = pane.expect('outer header still visible', header(TURNS, '▾'))
    pane.click(screen, header(TURNS, '▾'))
    pane.expect('selection falls back to parent when mouse hides the result', selected=header(TURNS, '[▸▶]'),
                absent=(GROUP, first, second, body_a, body_b))
    pane.tmux('send-keys', 'Escape')
    pane.wait('Escape clears selection', lambda s, styled: DRAFT in s and not highlighted(styled, newest))
    global_toggle(pane)


def check_stream_and_session_navigation(pane, server):
    pane.tmux('send-keys', 'C-u')
    pane.tmux('send-keys', '-l', 'STREAM_FIXTURE')
    pane.tmux('send-keys', 'Enter')
    require(server.started.wait(5), 'Pi did not request the synthetic stream', pane.tmux('capture-pane', '-p'))
    # Choose older output while the provider has not yet replied.
    for number in range(TURNS, TURNS - 4, -1):
        pane.raw(OLDER)
        pane.expect(f'select turn {number} before streaming', selected=header(number), draft=False)
    older = header(TURNS - 3)
    server.release.set()
    require(server.finished.wait(5), 'Synthetic stream did not finish')
    pane.settle()
    pane.expect('streaming does not pull an older selected fold offscreen', selected=older,
                absent=(r'STREAM_FINISHED',), draft=False)
    pane.tmux('send-keys', 'C-End')
    pane.expect('normal follow-to-end still reveals new content', r'STREAM_FINISHED', draft=False)
    pane.raw(TOGGLE)
    pane.settle()
    pane.expect('toggle does not jump back to a header manually scrolled offscreen', r'STREAM_FINISHED',
                absent=(older,), draft=False)
    pane.tmux('send-keys', '-l', '/tree')
    pane.tmux('send-keys', 'Enter')
    pane.expect('tree selector opens', r'Session Tree', draft=False)
    pane.tmux('send-keys', '-l', 'final_08')
    pane.expect('older branch point in picker', r'assistant: HISTORY_FINAL_08', draft=False)
    pane.tmux('send-keys', 'Enter', 'C-End')
    pane.wait('switching branch clears stale selection', lambda screen, styled:
              'Session Tree' not in screen and 'HISTORY_FINAL_08' in screen and 'STREAM_FINISHED' not in screen
              and not highlighted(styled, header(TURNS - 3)))
    pane.raw(OLDER)
    # The branch ends before its old timing metadata entry, so the last duration is unknown.
    pane.expect('can navigate folds in the selected branch', selected=r'[▸▶] took —', draft=False)
    pane.tmux('send-keys', '-l', '/reload')
    pane.tmux('send-keys', 'Enter')
    pane.expect('reload completes', r'Reloaded', draft=False)
    pane.tmux('send-keys', 'C-End')
    pane.raw(OLDER)
    pane.expect('navigation still sees targets from pre-reload renderer patches',
                selected=r'[▸▶] took —', draft=False)
    pane.tmux('send-keys', '-l', '/new')
    pane.tmux('send-keys', 'Enter')
    pane.expect('new session removes old transcript', absent=(r'HISTORY_FINAL', r'STREAM_FINISHED'), draft=False)
    pane.tmux('send-keys', '-l', DRAFT)
    pane.raw(TOGGLE)
    pane.expect('no stale action after replacing the session')


def run(root, cli, extension, baseline, server):
    project, agent, home = (root / n for n in ('project', 'agent', 'home'))
    for directory in (project, agent, home):
        directory.mkdir()
    (agent / 'settings.json').write_text(json.dumps(dict(
        tuiMode='fullscreen', defaultProvider='fold-fixture', defaultModel='fixture', enabledModels=['fold-fixture/*'],
        defaultTools=['read'], branchSummary=dict(skipPrompt=True),
        tidy=dict(collapseTurns='afterRun', groupTools=True, groupOpen=False,
                                        icons=False, userMessageTime=False))))
    # Replay supplies the history; the only inference request uses loopback.
    (agent / 'models.json').write_text(json.dumps(dict(providers={'fold-fixture': dict(
        baseUrl=f'http://127.0.0.1:{server.server_port}/v1', api='openai-completions', apiKey='fake-local',
        models=[dict(id='fixture')])})))
    session = root / 'session.jsonl'
    seed_session(session, project)
    env = dict(PATH=os.environ['PATH'], HOME=str(home), TMPDIR=str(root), LANG='C.UTF-8', COLORTERM='truecolor',
               XDG_CONFIG_HOME=str(root / 'config'), XDG_RUNTIME_DIR=str(root), SHELL='/bin/sh',
               PI_CODING_AGENT_DIR=str(agent), PI_OFFLINE='1', PI_SKIP_VERSION_CHECK='1', PI_TELEMETRY='0',
               NODE_DISABLE_COMPILE_CACHE='1')
    pane = Pane(root, env)
    version = subprocess.check_output([*cli, '--version'], env=env, text=True, timeout=10).strip()
    require(version == '1.6.1', 'expected Pi 1.6.1', version)
    try:
        pane.tmux('new-session', '-d', '-x', '112', '-y', '25', '-c', str(project), *cli,
                  '--offline', '--no-extensions', '-e', str(extension), '--no-mcp', '--no-skills',
                  '--no-context-files', '--no-prompt-templates', '--session', str(session))
        pane.expect('Tidy restored the newest folded turn', header(TURNS, '▸'), f'HISTORY_FINAL_{TURNS:02}',
                    absent=(header(1),), draft=False)
        require(pane.tmux('display-message', '-p', '#{alternate_on}').strip() == '1', 'Pi is not fullscreen')
        original = session.read_bytes()
        if not baseline:
            check_overlay(pane)
        pane.tmux('send-keys', '-l', DRAFT)
        pane.expect('draft in editor')
        (mouse_and_global if baseline else keyboard)(pane)
        pane.settle()
        pane.expect('draft still in editor at end')
        require(session.read_bytes() == original and not server.started.is_set(),
                'fold interaction unexpectedly changed the session or sent a request')
        if not baseline:
            check_stream_and_session_navigation(pane, server)
    finally:
        pane.tmux('kill-server', check=False)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('sdk_root', type=Path)
    parser.add_argument('feature_checkout', type=Path)
    parser.add_argument('--baseline', action='store_true')
    args = parser.parse_args()
    sdk, checkout = args.sdk_root.resolve(), args.feature_checkout.resolve()
    cli_js, extension = sdk / 'dist/cli.js', checkout / 'src/index.ts'
    if not cli_js.is_file() or not extension.is_file():
        parser.error(f'expected {cli_js} and {extension}')
    nix_wrapper = sdk.parent.parent.parent / 'bin/pi'
    cli = [str(nix_wrapper)] if (sdk.parent.name == 'node_modules' and nix_wrapper.is_file()) else ['node', str(cli_js)]
    with TemporaryDirectory(prefix='fold-pty-') as temp, ThreadingHTTPServer(('127.0.0.1', 0), Provider) as server:
        server.started, server.release, server.finished = Event(), Event(), Event()
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            run(Path(temp), cli, extension, args.baseline, server)
        finally:
            server.release.set()
            server.shutdown()
            thread.join(timeout=2)
    print('Passed: ' + ('fullscreen mouse folds, resize, Ctrl+O, and draft preservation.' if args.baseline else
                         'fullscreen keyboard folds, history scroll, resize, mouse and Ctrl+O, draft, overlays, streaming and session replacement.'))


if __name__ == '__main__':
    main()
