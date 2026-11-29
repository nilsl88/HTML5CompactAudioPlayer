"""Measure a local player with Playwright and its Chromium, Firefox and WebKit browsers."""

import argparse
import statistics

from playwright.sync_api import sync_playwright


INSTRUMENT = """() => {
  const counts = { mime: 0, reads: 0 };
  const probe = HTMLMediaElement.prototype.canPlayType;
  HTMLMediaElement.prototype.canPlayType = function (type) {
    counts.mime++;
    return probe.call(this, type);
  };
  const read = Storage.prototype.getItem;
  Storage.prototype.getItem = function (key) {
    if (key.includes(":probe:") || key.includes(":played:")) counts.reads++;
    return read.call(this, key);
  };
  const observer = new MutationObserver(() => {
    const play = document.getElementById("playPauseBtn");
    if (play && !play.disabled) {
      window.startupCounts = { ...counts };
      observer.disconnect();
    }
  });
  observer.observe(document, { subtree: true, attributes: true, attributeFilter: ["disabled"] });
  let clicked;
  document.addEventListener("click", event => {
    if (event.target.closest("#playPauseBtn")) clicked = performance.now();
  }, true);
  document.addEventListener("playing", event => {
    if (event.target.id === "audio" && clicked !== undefined && window.clickToPlaying === undefined) {
      window.clickToPlaying = performance.now() - clicked;
    }
  }, true);
}"""


def measure(browser, url):
    context = browser.new_context(locale="en-US", service_workers="block")
    try:
        context.add_init_script(f"({INSTRUMENT})()")
        page = context.new_page()
        page.goto(url)
        page.wait_for_function("window.startupCounts")
        if page.locator("#onboardingDialog").is_visible():
            page.locator("#onboardingOk").click()
        assert page.locator("#audio").get_attribute("src") is None
        page.locator("#playPauseBtn").click()
        page.wait_for_function("Number.isFinite(window.clickToPlaying)")
        return page.evaluate("""() => ({
          ...startupCounts, ms: clickToPlaying, source: document.querySelector("#audio").currentSrc
        })""")
    finally:
        context.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("url", help="player URL with a playable local book")
    parser.add_argument("--compare", help="second deployment of the same book")
    parser.add_argument("--runs", type=int, default=15)
    args = parser.parse_args()
    if args.runs < 1:
        parser.error("--runs must be positive")
    if args.compare == args.url:
        parser.error("--compare must point to the other deployment")
    with sync_playwright() as playwright:
        for engine in ("chromium", "firefox", "webkit"):
            browser = getattr(playwright, engine).launch()
            try:
                urls = [args.url, args.compare] if args.compare else [args.url]
                results = {url: [] for url in urls}
                for index in range(args.runs):
                    for url in (urls if index % 2 == 0 else reversed(urls)):
                        results[url].append(measure(browser, url))
                for url, samples in results.items():
                    print(f"{engine} {browser.version} {url} ({args.runs} fresh contexts)", flush=True)
                    for field, label in (("mime", "canPlayType calls"), ("reads", "availability reads"), ("ms", "click to playing (ms)")):
                        values = [sample[field] for sample in samples]
                        print(f"  {label} median {statistics.median(values):g}, range {min(values):g}–{max(values):g}")
                    print("  audio", sorted({sample["source"] for sample in samples}), flush=True)
            finally:
                browser.close()


if __name__ == "__main__":
    main()
