"""Exercise the built-in synthetic demo through the actual page."""
import os
from pathlib import Path
from playwright.sync_api import sync_playwright

with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=os.getenv("CHROMIUM_PATH"))
    page = browser.new_page(viewport={"width": 1500, "height": 1000})
    page.goto((Path(__file__).resolve().parents[1] / "index.html").as_uri())
    page.locator("#btnDemo").dispatch_event("click")
    for name, count in [("LampLevel", 1), ("ChannelMix", 4), ("SweepProfile", 3), ("TileBalance", 6)]:
        page.locator(".tree-row").filter(has_text=name).click()
        assert page.locator(f'.param-card[data-name="{name}"] .val-input').count() == count
    page.click("#btnConnect")
    page.click("#btnConnOk")
    page.wait_for_function("Live.protocol() === 'xcp'")
    page.click("#btnReadAll")
    page.wait_for_function("document.querySelector('#toast').textContent.includes('已回读')")
    assert page.evaluate("INCA.state.edits['TileBalance#5'].raw") == 37
    lamp = page.locator('.param-card[data-name="LampLevel"]')
    lamp.locator(".val-input").fill("12")
    lamp.locator(".val-input").press("Tab")
    lamp.locator(".btn-write").click()
    page.wait_for_function("document.querySelector('#toast').textContent.includes('已写入')")
    page.click("#btnStart")
    page.wait_for_function("INCA.state.livePoints.LightOutput?.length >= 2")
    page.click("#btnStop")
    page.click("#btnConnect")
    page.locator("#btnExportCal").dispatch_event("click")
    page.select_option("#calScope","whole")
    page.select_option("#calFormat","hex")
    with page.expect_download() as dl:
        page.click("#btnCalOk")
    text = Path(dl.value.path()).read_text()
    assert page.evaluate("(t) => Array.from(Parsers.parseHex(t).read(0x3200,2))", text) == [48,0]
    browser.close()
    print("synthetic demo page, axes, readback, write, sampling and downloaded HEX passed")
