// Runs rules/filter.js in a phone-sized Chromium against small stand-ins for
// Instagram's pages. Nothing here contacts Instagram.
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium, devices } = require('playwright');

const RULES = fs.readFileSync(path.join(__dirname, '../rules/filter.js'), 'utf8');
const SITE = 'https://www.instagram.com';

const post = (id, header, body = '<img srcset="x" style="height:300px;width:300px">') =>
  `<article id="${id}"><header><a href="/${id}/">${id}</a> ${header}</header>${body}<p>caption</p></article>`;
const NAV = '<nav><a id="home" href="/">Home</a><a id="search" href="/explore/">Search</a><a id="reels" href="/reels/">Reels</a></nav>';
const slide = (id) =>
  `<div class="slide" id="${id}"><video></video><div class="comments"><div style="height:1500px">comments</div></div></div>`;
const REEL_LIST = `<style>body{margin:0}.list{height:100vh;overflow-y:scroll;scroll-snap-type:y mandatory}
  .slide{height:100vh;scroll-snap-align:start;position:relative}.slide video{height:70vh;width:100%}
  .comments{height:20vh;overflow-y:auto}</style>
  <div class="list"><div>${slide('one')}${slide('two')}${slide('three')}</div></div>`;

const PAGES = {
  '/': NAV + '<main><div><a href="/stories/friend/">story</a></div>'
    + post('friend', '')
    + post('stranger', '<div role="button">Follow</div>')
    + post('suggested', '<span>Suggested for you</span>')
    + post('advert', '<span>Sponsored</span>')
    + post('friendreel', '', '<a href="/friendreel/reel/ABCDE12345/"><video></video></a>')
    + post('talker', '', '<img srcset="x"><span>Follow</span><span>Ad</span>')
    + '<section id="people"><div><h4>Suggested for you</h4><a href="/x/">x</a></div></section></main>',
  '/reel/FIRST11111/': REEL_LIST,
  '/direct/t/1/': '<div id="chat" style="height:300px;overflow-y:auto"><div style="height:2000px">chat <span>Suggested for you</span></div></div><div id="overlay"></div>',
  '/p/POST111111/': '<main><img srcset="x"><a id="own" href="/p/POST111111/c/1/"><img></a><a id="more" href="/p/OTHER11111/"><img></a><a id="mention" href="/p/OTHER11111/">text link</a></main>',
};

let browser;
before(async () => { browser = await chromium.launch(); });
after(() => browser.close());

async function open(address, settings = {}, pages = PAGES) {
  const context = await browser.newContext({ ...devices['Pixel 7'] });
  const page = await context.newPage();
  page.loads = [];
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (route.request().isNavigationRequest()) page.loads.push(url.pathname + url.search);
    route.fulfill({
      contentType: 'text/html',
      headers: { 'content-security-policy': "style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-eval'" },
      body: `<!DOCTYPE html><meta name="viewport" content="width=device-width, initial-scale=1"><body>${pages[url.pathname] ?? NAV + '<main>other</main>'}</body>`,
    });
  });
  // Wrapped the same way as rulesScript() in MainActivity.java.
  await context.addInitScript("if (window === top && location.hostname === 'www.instagram.com' && !window.QuietFeed) {"
    + `${RULES}\nQuietFeed.start(${JSON.stringify(settings)});}`);
  await page.goto(SITE + address).catch((e) => { if (!/interrupted|ERR_ABORTED/.test(e.message)) throw e; });
  await page.waitForTimeout(600);
  return page;
}
const where = (page) => { const u = new URL(page.url()); return u.pathname + u.search; };
const height = (page, sel) => page.$eval(sel, (el) => el.getBoundingClientRect().height);

describe('rules', { concurrency: 6 }, () => {

test('addresses are sent to the right place', async () => {
  await Promise.all([
    ['/', '/?variant=following'],
    ['/reels/', '/?variant=following'],
    ['/reels/audio/123456/', '/?variant=following'],
    ['/?quietfeed=stories', '/?quietfeed=stories'],
    ['/explore/', '/explore/search/'],
    ['/explore/people/', '/?variant=following'],
    ['/explore/search/', '/explore/search/'],
    ['/reel/FIRST11111/?igsh=abc', '/reel/FIRST11111/?igsh=abc'],
    ['/reels/FIRST11111/', '/reels/FIRST11111/'],
    ['/direct/inbox/', '/direct/inbox/'],
    ['/accounts/login/', '/accounts/login/'],
    ['/somebody/', '/somebody/'],
    ['/somebody/reels/', '/somebody/reels/'],
  ].map(async ([from, to]) => {
    const page = await open(from);
    assert.equal(where(page), to, from);
    await page.context().close();
  }));
});

test('the feed keeps friends and hides the rest', async () => {
  const page = await open('/?variant=following');
  for (const id of ['friend', 'talker', 'stranger']) assert.ok(await height(page, `#${id}`) > 0, id);
  for (const id of ['suggested', 'advert', 'friendreel', 'people', 'reels']) assert.equal(await height(page, `#${id}`), 0, id);
  await page.context().close();
});

test('reels from friends can be switched on', async () => {
  const page = await open('/?variant=following', { hideFeedReels: false });
  assert.ok(await height(page, '#friendreel') > 0);
  await page.context().close();
});

test('if Instagram drops the Following address, it stops retrying and filters strangers', async () => {
  const pages = { ...PAGES };
  const page = await open('/?variant=following', {}, pages);
  for (let i = 0; i < 8; i++) {
    await page.evaluate(() => history.replaceState({}, '', '/')).catch(() => {});
    await page.waitForTimeout(500);
  }
  assert.ok(page.loads.length <= 6, page.loads.join(' '));
  assert.equal(await height(page, '#stranger'), 0);
  assert.ok(await height(page, '#friend') > 0);
  await page.context().close();
});

test('tapping Home goes straight to the Following feed', async () => {
  const page = await open('/somebody/');
  await page.click('#home');
  await page.waitForTimeout(500);
  assert.equal(where(page), '/?variant=following');
  assert.ok(!page.loads.includes('/'));
  await page.context().close();
});

// A real finger swipe, sent through the browser's touch input.
async function swipe(page, x, from, to) {
  const cdp = await page.context().newCDPSession(page);
  const touch = (type, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: y === undefined ? [] : [{ x, y }] });
  await touch('touchStart', from);
  for (let step = 1; step <= 12; step++) {
    await touch('touchMove', from + ((to - from) * step) / 12);
    await page.waitForTimeout(16);
  }
  await touch('touchEnd');
  await page.waitForTimeout(600);
}
const onScreen = (page) => page.$$eval('.slide', (all) =>
  all.find((s) => Math.abs(s.getBoundingClientRect().top) < 5)?.id);

test('without the rules the stand-in reel list does scroll', async () => {
  const page = await open('/reel/FIRST11111/', { blockReels: false });
  await swipe(page, 200, 400, 50);
  assert.notEqual(await onScreen(page), 'one');
  await page.context().close();
});

test('a linked reel stays put, and its comments scroll', async () => {
  const page = await open('/reel/FIRST11111/');
  await swipe(page, 200, 400, 50);
  assert.equal(await onScreen(page), 'one');
  await page.evaluate(() => document.querySelector('.list').scrollTo({ top: 2000, behavior: 'smooth' }));
  await page.waitForTimeout(700);
  assert.equal(await onScreen(page), 'one', 'next button');
  await page.keyboard.press('ArrowDown');
  await page.waitForTimeout(300);
  assert.equal(await onScreen(page), 'one', 'arrow key');
  const box = await page.locator('#one .comments').boundingBox();
  await swipe(page, 200, box.y + box.height - 10, box.y + 10);
  assert.ok(await page.$eval('#one .comments', (el) => el.scrollTop) > 0, 'comments scroll');
  assert.equal(await onScreen(page), 'one');
  await page.context().close();
});

test('a reel address that moves on by itself comes back', async () => {
  const page = await open('/reel/FIRST11111/');
  await page.evaluate(() => history.pushState({}, '', '/reel/SECOND2222/'));
  await page.waitForTimeout(900);
  assert.equal(where(page), '/reel/FIRST11111/');
  await page.context().close();
});

test('a reel opened over a chat is locked, and the chat still scrolls', async () => {
  const page = await open('/direct/t/1/');
  await swipe(page, 100, 250, 100);
  assert.ok(await page.$eval('#chat', (el) => el.scrollTop) > 0);
  assert.ok(await page.locator('#chat span').isVisible());
  await page.$eval('#overlay', (el, html) => { el.style.cssText = 'position:fixed;inset:0;background:#000'; el.innerHTML = html; }, REEL_LIST);
  await page.waitForTimeout(400);
  await swipe(page, 200, 400, 50);
  assert.equal(await onScreen(page), 'one');
  // Close it and open another: the lock must follow.
  await page.$eval('#overlay', (el) => { el.innerHTML = ''; });
  await page.waitForTimeout(300);
  await page.$eval('#overlay', (el, html) => { el.innerHTML = html; }, REEL_LIST);
  await page.waitForTimeout(400);
  await swipe(page, 200, 400, 50);
  assert.equal(await onScreen(page), 'one');
  await page.context().close();
});

// The normal home page: stories row, then posts and a loader in the same column.
const HOME_WITH_STORIES = '<nav><a id="home" href="/">Home</a><a href="/direct/inbox/">Messages</a></nav><main><div><div id="column">'
  + '<div id="tray"><ul><li><button id="circle" aria-label="Story by friend, not seen"><canvas width="60" height="60"></canvas></button></li></ul></div>'
  + '<div id="feed">' + post('friend', '') + post('stranger', '<div role="button">Follow</div>') + '</div><div id="loader" style="height:50px">loading</div></div>'
  + '<div id="side"><h4>Suggested for you</h4></div></div></main>';
const FEED_WITHOUT_STORIES = NAV + '<main>' + post('friend', '') + '</main>';
const homePages = { get '/'() { return this.stories ? HOME_WITH_STORIES : FEED_WITHOUT_STORIES; } };

test('the Stories button opens a page with only the stories row', async () => {
  const pages = Object.create(homePages);
  const page = await open('/?variant=following', {}, pages);
  assert.ok(await height(page, '#friend') > 0);
  assert.equal(await page.innerText('#quietfeed-button'), 'Stories');
  pages.stories = true;
  await page.click('#quietfeed-button');
  await page.waitForTimeout(700);
  assert.equal(where(page), '/?quietfeed=stories');
  assert.ok(await page.locator('#circle').isVisible());
  for (const id of ['friend', 'stranger', 'loader', 'side']) assert.equal(await page.locator(`#${id}`).isVisible(), false, id);
  // Opening and closing a story comes back here, even without our address.
  await page.evaluate(() => history.pushState({}, '', '/stories/friend/1/'));
  await page.waitForTimeout(500);
  assert.equal(await page.locator('#quietfeed-button').count(), 0);
  await page.evaluate(() => history.pushState({}, '', '/'));
  await page.waitForTimeout(600);
  assert.equal(where(page), '/');
  assert.ok(await page.locator('#circle').isVisible());
  assert.equal(await page.locator('#stranger').isVisible(), false);
  await page.click('#quietfeed-button');
  await page.waitForTimeout(500);
  assert.equal(where(page), '/?variant=following');
  await page.context().close();
});

test('Home leaves the stories page', async () => {
  const page = await open('/?quietfeed=stories', {}, { '/': HOME_WITH_STORIES });
  await page.click('#home');
  await page.waitForTimeout(500);
  assert.equal(where(page), '/?variant=following');
  await page.context().close();
});

test('stories that load after the posts still show, and a missing row says so', async () => {
  const late = HOME_WITH_STORIES.replace(/<div id="tray">.*?<\/ul><\/div>/, '<div id="tray"></div>');
  const page = await open('/?quietfeed=stories', {}, { '/': late });
  assert.equal(await page.locator('#stranger').isVisible(), false);
  await page.waitForTimeout(10000);
  assert.match(await page.innerText('#quietfeed-empty'), /No stories/);
  await page.$eval('#tray', (el) => { el.innerHTML = '<a id="circle" href="/stories/friend/"><canvas></canvas></a>'; });
  await page.waitForTimeout(500);
  assert.ok(await page.locator('#circle').isVisible());
  assert.equal(await page.locator('#quietfeed-empty').count(), 0);
  assert.equal(await page.locator('#loader').isVisible(), false);
  await page.context().close();
});

test('no Stories button before logging in', async () => {
  const page = await open('/?variant=following', {}, { '/': '<main>Log in</main>' });
  assert.equal(await page.locator('#quietfeed-button').count(), 0);
  await page.context().close();
});

test('a single post hides the tiles of other posts', async () => {
  const page = await open('/p/POST111111/');
  assert.equal(await page.locator('#more').isVisible(), false);
  assert.ok(await page.locator('#own').count() && await page.$eval('#own', (el) => getComputedStyle(el).display !== 'none'));
  assert.equal(await page.locator('#mention').isVisible(), true);
  await page.context().close();
});

});
