import test from "node:test";
import assert from "node:assert/strict";
import { filterSafeCookies, upgradeHttpToHttps } from "../src/proxy/security.js";

test("filterSafeCookies keeps only adultchecked, locale, and currency cookies", () => {
  const input =
    "PHPSESSID=secret123; adultchecked=1; __dl_sid=auth999; locale=en-us; currency=USD; _ga=GA1.2.3";
  assert.equal(filterSafeCookies(input), "adultchecked=1; locale=en-us; currency=USD");
});

test("filterSafeCookies strips everything when no safe cookies exist", () => {
  assert.equal(filterSafeCookies("PHPSESSID=secret123; __cf_bm=abc"), "");
  assert.equal(filterSafeCookies(""), "");
});

test("upgradeHttpToHttps upgrades plain http://www.dlsite.com only", () => {
  assert.equal(
    upgradeHttpToHttps("http://www.dlsite.com/maniax/work/=/product_id/RJ265004.html"),
    "https://www.dlsite.com/maniax/work/=/product_id/RJ265004.html"
  );
  assert.equal(upgradeHttpToHttps("https://www.dlsite.com/home/"), null);
  assert.equal(upgradeHttpToHttps("http://img.dlsite.jp/a.jpg"), null);
});
