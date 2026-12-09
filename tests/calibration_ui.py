"""Run with Python Playwright and Chromium. Uses only local synthetic files."""
import os
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]


def upload(page, selector, name, text):
    page.locator(selector).set_input_files(dict(name=name, mimeType="text/plain", buffer=text.encode()))


def exercise(browser, order):
    page = browser.new_page(viewport={"width": 1500, "height": 1000})
    page.set_default_timeout(5000)
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto((ROOT / "index.html").as_uri())
    # Observe application payload bytes before the demo slave decodes them.
    page.evaluate("""() => {
        const write = XCP.XcpClient.prototype.write;
        window.writes = [];
        XCP.XcpClient.prototype.write = function(address, bytes) {
            writes.push([address, Array.from(bytes)]);
            return write.call(this, address, bytes);
        };
    }""")
    a2l = f"""
/begin MOD_COMMON "" BYTE_ORDER {order} /end MOD_COMMON
/begin COMPU_METHOD Scale "" LINEAR "%3.1" "unit" COEFFS_LINEAR 0.5 0 /end COMPU_METHOD
/begin RECORD_LAYOUT Word FNC_VALUES 1 UWORD COLUMN_DIR DIRECT /end RECORD_LAYOUT
/begin CHARACTERISTIC Gain "" VALUE 0x100 Word 0 Scale 0 100 /end CHARACTERISTIC
/begin MEASUREMENT Sensor "" UWORD Scale 0 0 0 100 ECU_ADDRESS 0x120 /end MEASUREMENT
"""
    upload(page, "#fileA2l", "gain.a2l", a2l)
    page.wait_for_function("window.INCA?.state.chars.length === 1")
    little = order == "MSB_LAST"
    upload(page, "#fileHex", "ref.hex", ":040100000800ABCD7B" if little else ":040100000008ABCD7B")
    page.wait_for_function("INCA.state.chars[0].p === 4")
    page.locator('.tree-row[data-kind="CHARACTERISTIC"]').click()
    page.locator("#btnConnect").click()
    page.locator("#btnConnOk").click()
    page.wait_for_function("document.querySelector('.pc-ecu').textContent.includes('4')")
    for button, physical in [(".btn-write", 10), ("Enter", 11), ("#btnWriteAll", 12)]:
        inp = page.locator(".val-input")
        inp.fill(str(physical))
        if button == "Enter":
            inp.press("Enter")
        else:
            inp.press("Tab")
            page.locator(button).click()
        page.wait_for_function("(v) => window.writes.at(-1)?.[1].includes(v * 2)", arg=physical)
        page.wait_for_function("document.querySelector('#toast').textContent.includes('已写入') || document.querySelector('#toast').textContent.includes('成功 1')")
        expected_bytes = [physical * 2, 0] if little else [0, physical * 2]
        assert page.evaluate("writes.at(-1)") == [256, expected_bytes]
        # Change the working value again, so the read must fetch the ECU value.
        inp.fill("19")
        inp.press("Tab")
        page.locator("#btnReadAll").click()
        page.wait_for_function("(v) => INCA.state.edits['Gain#0'].physical === v", arg=physical)
        assert page.evaluate("INCA.state.edits['Gain#0'].raw") == physical * 2
        assert page.evaluate("INCA.state.chars[0].p") == 4
        page.locator("#btnExportCal").dispatch_event("click")
        page.select_option("#calScope", "whole")
        page.select_option("#calFormat", "hex")
        with page.expect_download() as result:
            page.locator("#btnCalOk").click()
        downloaded = Path(result.value.path()).read_text()
        data = page.evaluate("(text) => Array.from(Parsers.parseHex(text).segments[0].bytes)", downloaded)
        expected = ([2 * physical, 0] if little else [0, 2 * physical]) + [0xAB, 0xCD]
        assert data == expected, (data, expected)
    page.locator('.tree-row[data-kind="MEASUREMENT"]').click()
    page.locator("#btnStart").click()
    page.wait_for_function("INCA.state.livePoints.Sensor?.length >= 2")
    page.locator("#btnStop").click()
    times = page.evaluate("INCA.state.livePoints.Sensor.map(p => p.t)")
    assert times == sorted(set(times))
    page.locator("#btnConnect").click()
    assert not page.evaluate("Live.isConnected()")
    upload(page, "#fileA2l", "other.a2l", a2l)
    page.wait_for_function("INCA.state.currentA2l === 'other.a2l'")
    assert page.evaluate("INCA.state.image === null && !Object.keys(INCA.state.edits).length")
    page.locator("#chipA2l").click()
    page.locator('#fileMenuA2l [data-f="gain.a2l"].file-menu-item').click()
    assert page.evaluate("INCA.state.edits['Gain#0'].physical") == 12
    assert page.evaluate("Array.from(INCA.state.image.segments[0].bytes)") == (
        [8, 0, 171, 205] if little else [0, 8, 171, 205])
    assert not errors, errors
    page.close()


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.getenv("CHROMIUM_PATH"))
        for byte_order in ["MSB_LAST", "MSB_FIRST"]:
            exercise(browser, byte_order)
            print(byte_order, "import/edit/write/read/export/poll/disconnect/project switch passed")
        browser.close()
