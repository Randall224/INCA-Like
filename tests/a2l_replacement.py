"""Verify replacement A2Ls through the offline file inputs and HEX download."""
from pathlib import Path
import os
from playwright.sync_api import sync_playwright
from calibration_ui import ROOT, upload


def definition(addr, order, extra):
    return f"""
/begin MOD_COMMON "" BYTE_ORDER {order} /end MOD_COMMON
/begin COMPU_METHOD ID "" IDENTICAL "%3.0" "" /end COMPU_METHOD
/begin RECORD_LAYOUT Word FNC_VALUES 1 UWORD COLUMN_DIR DIRECT /end RECORD_LAYOUT
/begin CHARACTERISTIC Gain "" VALUE {addr} Word 0 ID 0 9999 /end CHARACTERISTIC
/begin CHARACTERISTIC {extra} "" VALUE {addr + 8} Word 0 ID 0 9999 /end CHARACTERISTIC
"""


def load(page, name, text, addr):
    upload(page, '#fileA2l', name, text)
    page.wait_for_function('(a) => INCA.state.chars[0]?.a === a', arg=addr)


def verify_new(page):
    state = page.evaluate("() => ({edits:INCA.state.edits, image:!!INCA.state.image, reference:INCA.state.chars[0].p, selected:[...INCA.state.selectedChars]})")
    assert state == dict(edits={}, image=False, reference=None, selected=[]), state


def run(browser, reload_first):
    page = browser.new_page(viewport=dict(width=1500, height=1000))
    page.goto((ROOT / 'index.html').as_uri())
    old = definition(256, 'MSB_LAST', 'OldOnly')
    new = definition(512, 'MSB_FIRST', 'NewOnly')
    load(page, 'cal.a2l', old, 256)
    upload(page, '#fileHex', 'old.hex', ':020100003412B7\n:00000001FF')
    page.wait_for_function('INCA.state.chars[0].p === 4660')
    page.locator('.tree-row[data-i="0"]').click()
    inp = page.locator('.val-input').first
    inp.fill('49')
    inp.press('Tab')
    page.locator('#btnSaveSession').dispatch_event('click')
    if reload_first:
        page.reload()
    load(page, 'cal.a2l', new, 512)
    verify_new(page)
    # Two S1 records at 0x200 and 0x208 with a six-byte hole.
    upload(page, '#fileHex', 'new.s19', 'S10502000032C6\nS10502080003ED\nS9030000FC')
    page.wait_for_function('INCA.state.chars[0].p === 50')
    page.locator('.tree-row[data-i="0"]').click()
    inp = page.locator('.val-input').first
    inp.fill('258')
    inp.press('Tab')
    page.locator('#btnExportCal').dispatch_event('click')
    page.select_option('#calScope', 'whole')
    page.select_option('#calFormat', 'hex')
    with page.expect_download() as result:
        page.click('#btnCalOk')
    text = Path(result.value.path()).read_text()
    segments = page.evaluate('(t) => Parsers.parseHex(t).segments.map(s => [s.start,...s.bytes])', text)
    assert segments == [[512, 1, 2], [520, 0, 3]], segments
    if not reload_first:
        for label, addr, raw in [('cal.a2l', 256, 49), ('cal.a2l (2)', 512, 258)]:
            page.click('#chipA2l')
            page.locator(f'#fileMenuA2l .file-menu-item[data-f="{label}"]').click()
            assert page.evaluate('INCA.state.chars[0].a') == addr
            assert page.evaluate("INCA.state.edits['Gain#0'].raw") == raw
    page.locator('#btnSaveSession').dispatch_event('click')
    page.reload()
    load(page, 'cal.a2l', new, 512)
    assert page.evaluate("INCA.state.edits['Gain#0'].raw") == 258
    page.close()


if __name__ == '__main__':
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.getenv('CHROMIUM_PATH'))
        for reload_first in [False, True]:
            run(browser, reload_first)
        print('hot replacement, cold replacement, identical reimport and sparse export passed')
        browser.close()
