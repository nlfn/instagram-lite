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

async function open(address, settings = {}, pages = PAGES, script = '') {
  const context = await browser.newContext({ ...devices['Pixel 7'] });
  const page = await context.newPage();
  page.loads = [];
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (route.request().isNavigationRequest()) page.loads.push(url.pathname + url.search);
    route.fulfill({
      contentType: 'text/html',
      headers: { 'content-security-policy': "style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline' 'unsafe-eval'" },
      body: `<!DOCTYPE html><meta name="viewport" content="width=device-width, initial-scale=1"><body>${pages[url.pathname] ?? NAV + '<main>other</main>'}</body>`,
    });
  });
  await context.addInitScript(script);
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
  for (const id of ['friend', 'talker', 'stranger', 'friendreel']) assert.ok(await height(page, `#${id}`) > 0, id);
  for (const id of ['suggested', 'advert', 'people', 'reels']) assert.equal(await height(page, `#${id}`), 0, id);
  await page.context().close();
});

test('reels from friends can be switched off', async () => {
  const page = await open('/?variant=following', { showFeedReels: false });
  assert.equal(await height(page, '#friendreel'), 0);
  await page.context().close();
});

test('a reel opened from the feed cannot be scrolled to another', async () => {
  const suggested = post('sugreel', '<span>Suggested for you</span>', '<a href="/x/reel/ZZZZZ99999/"><video></video></a>');
  const page = await open('/?variant=following', {}, { '/': PAGES['/'] + suggested });
  assert.equal(await height(page, '#sugreel'), 0);
  // Instagram may change the address, or only cover the feed. Try both.
  for (const address of ['/reel/ABCDE12345/', '/?variant=following']) {
    await page.evaluate(([html, to]) => {
      history.pushState({}, '', to);
      const cover = document.createElement('div');
      cover.id = 'cover';
      cover.style.cssText = 'position:fixed;inset:0;background:#000';
      cover.innerHTML = html;
      document.body.append(cover);
    }, [REEL_LIST, address]);
    await page.waitForTimeout(600);
    await swipe(page, 200, 400, 50);
    assert.equal(await onScreen(page), 'one', address);
    await page.evaluate(() => document.querySelector('#cover').remove());
    await page.waitForTimeout(400);
  }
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
const told = (page) => page.evaluate(() => window.told.at(-1));
// Stands in for the message channel that the app provides.
const APP = 'window.told = []; window.quietFeedApp = { postMessage: (m) => window.told.push(JSON.parse(m)) };';

test('the stories view shows only the stories row, pinned to the top', async () => {
  const page = await open('/', { storiesView: true }, { '/': HOME_WITH_STORIES }, APP);
  assert.equal(where(page), '/');
  assert.ok(await page.locator('#circle').isVisible());
  for (const id of ['home', 'friend', 'stranger', 'loader', 'side']) assert.equal(await page.locator(`#${id}`).isVisible(), false, id);
  const row = await page.locator('[data-quietfeed-row]').boundingBox();
  assert.equal(row.y, 0);
  assert.equal((await told(page)).storiesHeight, row.height);
  // A story opens in the same view, unfiltered, and closing it brings the row back.
  const before = await page.evaluate(() => window.told.length);
  await page.evaluate(() => history.pushState({}, '', '/stories/friend/1/'));
  await page.waitForTimeout(500);
  assert.ok(await page.locator('#home').isVisible());
  assert.equal(await page.evaluate(() => window.told.length), before);
  await page.evaluate(() => history.pushState({}, '', '/'));
  await page.waitForTimeout(500);
  assert.equal(where(page), '/');
  assert.equal(await page.locator('#stranger').isVisible(), false);
  await page.context().close();
});

test('a stories row that loads late is picked up', async () => {
  const late = HOME_WITH_STORIES.replace(/<div id="tray">.*?<\/ul><\/div>/, '<div id="tray"></div>');
  const page = await open('/', { storiesView: true }, { '/': late }, APP);
  assert.equal(await told(page), undefined, 'still waiting');
  await page.waitForTimeout(4800);
  assert.equal((await told(page)).storiesHeight, 0);
  assert.equal(await page.locator('#stranger').isVisible(), false);
  await page.$eval('#tray', (el) => { el.innerHTML = '<a id="circle" href="/stories/friend/"><canvas height="60"></canvas></a>'; });
  await page.waitForTimeout(400);
  assert.ok((await told(page)).storiesHeight >= 60);
  await page.context().close();
});

test('the feed leaves a gap for the stories row and says where it is', async () => {
  const bar = '<header id="bar" style="position:sticky;top:0;height:44px;background:#fff">bar</header>';
  const feed = `<style>body{margin:0}</style>${bar}<main><div id="list">${post('friend', '')}${'<article style="height:900px">more</article>'.repeat(3)}</div></main>`;
  const page = await open('/?variant=following', {}, { '/': feed }, APP);
  assert.deepEqual(await told(page), { gap: 0, gapTop: 44, barBottom: 44 });
  await page.evaluate(() => QuietFeed.page.setStoriesHeight(98.5));
  await page.waitForTimeout(400);
  assert.deepEqual(await told(page), { gap: 98.5, gapTop: 44, barBottom: 44 });
  assert.equal(await page.$eval('#friend', (el) => el.getBoundingClientRect().top), 142.5);
  // Scrolling must not change the reported place, or the row would drift.
  const count = await page.evaluate(() => window.told.length);
  await page.evaluate(() => window.scrollTo(0, 700));
  await page.waitForTimeout(400);
  assert.equal(await page.evaluate(() => window.told.length), count);
  await page.evaluate(() => history.pushState({}, '', '/somebody/'));
  await page.waitForTimeout(500);
  assert.equal((await told(page)).gapTop, -1);
  await page.context().close();
});

test('watched stories are left out, by label or by ring color', async () => {
  const circle = (id, label, color) => `<li id="${id}"><button ${label ? `aria-label="${label}"` : ''}><canvas width="40" height="40" data-color="${color}"></canvas></button></li>`;
  const home = `<main><div><div id="tray"><ul style="display:flex">
    ${circle('new', 'Story by a, not seen', '')}${circle('old', 'Story by b, seen', '')}
    ${circle('bright', 'Story by c', '#e1306c')}${circle('gray', 'Story by d', '#dbdbdb')}${circle('blank', 'Story by e', '')}
    <li id="mine"><button aria-label="Your story">+</button></li></ul></div>${post('friend', '')}</div></main>
    <canvas></canvas>`;
  const draw = `addEventListener('DOMContentLoaded', () => document.querySelectorAll('canvas[data-color]').forEach((c) => {
    if (!c.dataset.color) return;
    const g = c.getContext('2d'); g.strokeStyle = c.dataset.color; g.lineWidth = 4; g.arc(20, 20, 16, 0, 7); g.stroke();
  }));`;
  const page = await open('/', { storiesView: true }, { '/': home }, APP + draw);
  for (const id of ['new', 'bright', 'blank', 'mine']) assert.ok(await page.locator(`#${id}`).isVisible(), id);
  for (const id of ['old', 'gray']) assert.equal(await page.locator(`#${id}`).isVisible(), false, id);
  await page.evaluate(() => document.querySelectorAll('#new, #bright, #blank, #mine').forEach((el) => el.remove()));
  await page.waitForTimeout(400);
  assert.equal((await told(page)).storiesHeight, 0, 'nothing new, no row');
  await page.context().close();
});

for (const nextButton of [true, false]) {
  test(`an ad between stories is skipped ${nextButton ? 'with the Next button' : 'by tapping the right side'}`, async () => {
    const viewer = `<style>body{margin:0}</style><div id="stage" style="height:100vh"><span id="tag">Sponsored</span><p>content</p></div>
      ${nextButton ? '<button><svg aria-label="Next" width="20" height="20"></svg></button>' : ''}`;
    const advance = `window.moves = 0; addEventListener('DOMContentLoaded', () => {
      const target = ${nextButton} ? document.querySelector('button') : document.querySelector('#stage');
      target.addEventListener('click', (e) => { if (${nextButton} || e.clientX > innerWidth / 2) { window.moves += 1; document.querySelector('#tag').textContent = 'friend'; } });
    });`;
    const page = await open('/stories/friend/1/', {}, { '/stories/friend/1/': viewer }, advance);
    await page.waitForTimeout(800);
    assert.equal(await page.evaluate(() => window.moves), 1);
    assert.ok(await page.locator('#stage p').isVisible());
    await page.context().close();
  });
}

test('a story is not skipped because an ad waits off screen', async () => {
  const viewer = '<button aria-label="Next" onclick="window.moves = 1">next</button><div style="position:fixed;left:100vw;top:50px;width:100vw">'
    + '<span>Sponsored</span></div><p>friend</p>';
  const page = await open('/stories/friend/1/', {}, { '/stories/friend/1/': viewer });
  assert.ok(await page.locator('p').isVisible());
  assert.equal(await page.evaluate(() => document.documentElement.hasAttribute('data-quietfeed-ad')), false);
  await page.context().close();
});

for (const buttons of [true, false]) {
  test(`going back past ads in stories works ${buttons ? 'with buttons' : 'with taps on the page'}`, async () => {
    const viewer = `<style>body{margin:0}</style><div id="stage" style="height:90vh"><span id="tag"></span><p>content</p></div>
      ${buttons ? '<button aria-label="Previous">p</button><button aria-label="Next">n</button>' : ''}`;
    const script = `window.items = ['first', 'Sponsored', 'Sponsored', 'second']; window.at = 0;
      window.move = (by) => { at = Math.min(items.length - 1, Math.max(0, at + by)); document.querySelector('#tag').textContent = items[at]; };
      addEventListener('DOMContentLoaded', () => {
        move(0);
        document.querySelector('#stage').addEventListener('click', (e) => move(e.clientX < innerWidth / 3 ? -1 : 1));
        document.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => move(b.textContent === 'p' ? -1 : 1)));
      });`;
    const page = await open('/stories/friend/1/', {}, { '/stories/friend/1/': viewer }, script);
    const now = () => page.innerText('#tag');
    await page.touchscreen.tap(350, 300);
    await page.waitForTimeout(1500);
    assert.equal(await now(), 'second', 'forward over both ads');
    await page.touchscreen.tap(40, 300);
    await page.waitForTimeout(1500);
    assert.equal(await now(), 'first', 'back over both ads');
    // The story then ends by itself, which moves on to the ad: go forward again.
    await page.waitForTimeout(1000);
    await page.evaluate(() => move(1));
    await page.waitForTimeout(1500);
    assert.equal(await now(), 'second', 'forward when a story ends');
    await page.context().close();
  });
}

test('an ad that cannot be skipped is shown rather than a black screen', async () => {
  const page = await open('/stories/friend/1/', {}, { '/stories/friend/1/': '<span>Sponsored</span><p>ad</p>' });
  assert.equal(await page.locator('p').isVisible(), false);
  await page.waitForTimeout(3800);
  assert.ok(await page.locator('p').isVisible());
  await page.context().close();
});

const PICTURE = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
const seenFeed = (ids, height = 700) => '<main>' + ids.map((id) =>
  `<article id="${id}" style="height:${height}px"><img src="${PICTURE}" style="display:block;width:100%;height:80px"><a href="/friend/p/${id}/">1h</a></article>`).join('') + '</main>';
const manyIds = (count) => Array.from({ length: count }, (_, i) => `POSTID${10 + i}`);
const saveSeen = (page, ids) => page.evaluate((all) => localStorage.setItem('quietfeed.seen.v3', JSON.stringify(all)), ids);

test('posts are not marked as seen just because the page loaded', async () => {
  // Before pictures load, posts are short, so several fit on the first screen.
  const page = await open('/?variant=following', {}, { '/': seenFeed(manyIds(8), 120) });
  await page.waitForTimeout(1500);
  for (let i = 0; i < 2; i++) {
    await page.reload();
    await page.waitForTimeout(1500);
  }
  assert.equal(await page.$$eval('article', (all) => all.filter((el) => el.offsetHeight > 0).length), 8);
  await page.context().close();
});

test('posts you looked at and scrolled past are gone after a refresh, not before', async () => {
  const ids = manyIds(6);
  const page = await open('/?variant=following', {}, { '/': seenFeed(ids) });
  await page.waitForTimeout(800);
  await swipe(page, 200, 750, 50);
  await page.waitForTimeout(800);
  assert.ok(await page.evaluate(() => window.scrollY) > 400);
  assert.ok(await height(page, `#${ids[0]}`) > 0, 'still there until you refresh');
  await page.reload();
  await page.waitForTimeout(500);
  assert.equal(await height(page, `#${ids[0]}`), 0);
  assert.ok(await height(page, `#${ids[2]}`) > 0, 'not reached yet');
  await page.context().close();
});

test('posts whose pictures have not loaded are not marked, even while scrolling', async () => {
  // Pictures arrive only after a refresh; until then each post is a short stub.
  const ids = manyIds(12);
  const stub = '<main>' + ids.map((id) => `<article id="${id}"><a href="/friend/p/${id}/">1h</a>`
    + '<img src="/never.jpg" style="display:block;width:300px;min-height:90px"></article>').join('') + '</main>';
  const page = await open('/?variant=following', {}, { '/': stub });
  await swipe(page, 200, 500, 250);
  await page.waitForTimeout(1200);
  await swipe(page, 200, 500, 250);
  await page.waitForTimeout(1200);
  assert.ok(await page.evaluate(() => window.scrollY) > 100);
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('quietfeed.seen.v3') ?? '[]')), []);
  await page.context().close();
});

test('only the posts you passed are marked over a longer scroll', async () => {
  const ids = manyIds(14);
  const page = await open('/?variant=following', {}, { '/': seenFeed(ids) });
  for (let i = 0; i < 6; i++) {
    await swipe(page, 200, 700, 200);
    await page.waitForTimeout(500);
  }
  const marked = await page.evaluate(() => JSON.parse(localStorage.getItem('quietfeed.seen.v3') ?? '[]'));
  const passed = await page.$$eval('article', (all) => all.filter((el) => el.getBoundingClientRect().bottom < innerHeight * 0.4).map((el) => el.id));
  assert.ok(marked.length >= 3);
  assert.ok(marked.every((id) => passed.includes(id)), `${marked} / ${passed}`);
  await page.context().close();
});

// Loads batches the hardest way for us: only when its loader comes into view, and
// never again while the loader simply stays there.
const batchedFeed = (batches) => `<main><div id="list"></div><div id="loader" style="height:60px">loading</div></main><script>
  const batches = ${JSON.stringify(batches.map((ids) => seenFeed(ids).slice(6, -7)))};
  new IntersectionObserver(([entry]) => {
    if (entry.isIntersecting) setTimeout(() => list.insertAdjacentHTML('beforeend', batches.shift() ?? ''), 150);
  }).observe(loader);
</script>`;
const shown = (page) => page.$$eval('article', (all) => all.filter((el) => el.offsetHeight === 700).map((el) => el.id));

test('a refresh shows new posts, then goes on to older ones you have not seen', async () => {
  const seen = manyIds(18);
  const page = await open('/?variant=following', {}, { '/': batchedFeed([
    ['NEWPOST1', ...seen.slice(0, 5)], seen.slice(5, 10), seen.slice(10, 15), [...seen.slice(15), 'OLDER001', 'OLDER002']]) });
  await saveSeen(page, seen);
  await page.reload();
  await page.waitForTimeout(9500);
  assert.deepEqual(await shown(page), ['NEWPOST1']);
  assert.equal(await page.locator('[data-quietfeed-end="done"]').count(), 0, 'not before you scroll there');
  await swipe(page, 200, 700, 300);
  await page.waitForTimeout(4500);
  assert.deepEqual(await shown(page), ['NEWPOST1', 'OLDER001', 'OLDER002']);
  const tops = await page.$$eval('#NEWPOST1, #OLDER001', (all) => all.map((el) => el.getBoundingClientRect().top));
  assert.equal(tops[1] - tops[0], 700, 'no gap between them');
  assert.equal(await page.locator('[data-quietfeed-end]').count(), 0);
  await page.context().close();
});

test('a refresh with nothing new goes to older posts without scrolling', async () => {
  const seen = manyIds(18);
  const page = await open('/?variant=following', {}, { '/': batchedFeed([seen.slice(0, 6), seen.slice(6, 12), seen.slice(12), ['OLDER001']]) });
  await saveSeen(page, seen);
  await page.reload();
  await page.waitForTimeout(5000);
  assert.deepEqual(await shown(page), ['OLDER001']);
  assert.ok(await page.$eval('#OLDER001', (el) => el.getBoundingClientRect().top) < 50);
  await page.context().close();
});

test('when nothing is left there is a note, and tapping it brings seen posts back', async () => {
  const seen = manyIds(6);
  const page = await open('/?variant=following', {}, { '/': batchedFeed([seen.slice(0, 3), seen.slice(3)]) });
  await saveSeen(page, seen);
  await page.reload();
  await page.waitForTimeout(3000);
  assert.equal(await page.locator('[data-quietfeed-end="done"]').count(), 0, 'still looking');
  await page.waitForTimeout(8500);
  const note = await page.locator('[data-quietfeed-end="done"]').boundingBox();
  await page.touchscreen.tap(200, note.y + 75);
  await page.waitForTimeout(500);
  assert.deepEqual(await shown(page), seen);
  await page.context().close();
});

test('seen posts never flash up when more posts load', async () => {
  const ids = manyIds(4);
  const page = await open('/?variant=following', {}, { '/': '<main><p>loading</p></main>' });
  await saveSeen(page, ids);
  await page.reload();
  const heights = await page.evaluate((html) => new Promise((done) => {
    document.querySelector('main').innerHTML = html;
    requestAnimationFrame(() => done([...document.querySelectorAll('article')].map((el) => el.offsetHeight)));
  }), seenFeed(ids));
  assert.deepEqual(heights, [0, 0, 0, 0]);
  await page.context().close();
});

async function fingers(page) {
  const cdp = await page.context().newCDPSession(page);
  return (type, ...points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
}

test('holding a reel plays it at double speed until you let go', async () => {
  const reel = `<style>body{margin:0}</style><video style="width:100%;height:80vh"></video>
    <div id="layer" style="position:absolute;inset:0" onclick="window.taps = (window.taps || 0) + 1"></div>`;
  const page = await open('/reel/FIRST11111/', {}, { '/reel/FIRST11111/': reel });
  // Stand in for a playing video that Instagram pauses when it is pressed.
  await page.evaluate(() => {
    const video = document.querySelector('video');
    window.paused = false;
    Object.defineProperty(video, 'paused', { get: () => window.paused });
    video.play = async () => { window.paused = false; };
    addEventListener('pointerdown', () => setTimeout(() => { window.paused = true; video.dispatchEvent(new Event('pause')); }, 550));
  });
  const touch = await fingers(page);
  const rate = () => page.$eval('video', (video) => video.playbackRate);
  await touch('touchStart', [200, 300]);
  await page.waitForTimeout(150);
  assert.equal(await rate(), 1, 'not yet');
  await page.waitForTimeout(600);
  assert.equal(await rate(), 2);
  assert.equal(await page.innerText('#quietfeed-badge'), '2x');
  assert.equal(await page.evaluate(() => window.paused), false, 'keeps playing');
  await touch('touchEnd');
  await page.waitForTimeout(200);
  assert.equal(await rate(), 1);
  assert.equal(await page.locator('#quietfeed-badge').count(), 0);
  assert.equal(await page.evaluate(() => window.taps), undefined, 'letting go is not a tap');
  await page.waitForTimeout(400);
  await page.touchscreen.tap(200, 300);
  await page.waitForTimeout(200);
  assert.equal(await page.evaluate(() => window.taps), 1, 'a normal tap still works');
  assert.equal(await rate(), 1);
  await page.context().close();
});

test('swiping over a video scrolls the feed at normal speed, and stories keep their own hold', async () => {
  const video = '<video style="width:100%;height:500px"></video>';
  const page = await open('/?variant=following', {}, { '/': `<main><article>${video}</article><div style="height:3000px"></div></main>`,
    '/stories/friend/1/': video });
  await swipe(page, 200, 400, 100);
  assert.ok(await page.evaluate(() => window.scrollY) > 100);
  assert.equal(await page.$eval('video', (el) => el.playbackRate), 1);
  await page.goto(`${SITE}/stories/friend/1/`);
  const touch = await fingers(page);
  await touch('touchStart', [200, 300]);
  await page.waitForTimeout(600);
  assert.equal(await page.$eval('video', (el) => el.playbackRate), 1);
  await touch('touchEnd');
  await page.context().close();
});

test('pinching a photo zooms it, and letting go puts it back', async () => {
  const feed = `<style>body{margin:0}</style><main><article style="overflow:hidden"><img id="photo" src="${PICTURE}" style="display:block;width:100%;height:400px">
    <a id="layer" href="/friend/p/PHOTO111/" style="position:absolute;top:0;left:0;width:100%;height:400px"></a></article><div style="height:3000px"></div></main>`;
  const page = await open('/?variant=following', {}, { '/': feed });
  const touch = await fingers(page);
  await touch('touchStart', [180, 200], [220, 200]);
  for (let i = 1; i <= 8; i++) {
    await touch('touchMove', [180 - i * 5, 200 + i * 3], [220 + i * 5, 200 + i * 3]);
    await page.waitForTimeout(16);
  }
  const box = await page.locator('#quietfeed-zoom').boundingBox();
  assert.ok(Math.abs(box.width - 412 * 3) < 5, `three times as wide, got ${box.width}`);
  // The spot between the fingers stays between the fingers.
  assert.ok(Math.abs((200 - box.x) / box.width - 200 / 412) < 0.01);
  assert.ok(Math.abs((224 - box.y) / box.height - 200 / 400) < 0.01);
  assert.equal(await page.evaluate(() => window.scrollY), 0, 'the page stays still');
  await touch('touchEnd');
  await page.waitForTimeout(500);
  assert.equal(await page.locator('#quietfeed-zoom').count(), 0);
  assert.equal(where(page), '/?variant=following', 'letting go does not open the post');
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
