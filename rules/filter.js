/*
 * Quiet Feed: the rules the Android app loads into Instagram's pages. They hide,
 * redirect and lock things on the page you already have open, and skip story ads.
 * They make no network requests of their own and never read your password, cookies
 * or messages.
 */
(function (root) {
  'use strict';

  const DEFAULTS = {
    followingFeed: true, // always open the Following feed instead of the mixed home feed
    hideSuggested: true, // hide ads and "Suggested for you" if any still appear
    showFeedReels: true, // keep reels from people you follow in the feed
    blockReels: true, // no Reels tab, and a reel you open cannot be scrolled to another
    blockExplore: true, // no Explore grid (searching for people still works)
    hideSeenPosts: true, // after a refresh, leave out posts you already scrolled past
    hideSeenStories: true, // leave out stories you already watched
    skipStoryAds: true, // move on when an ad appears between stories
    storiesView: false, // set by the app: this page is the stories row above the feed
  };

  const FOLLOWING_URL = '/?variant=following';
  const SEARCH_URL = '/explore/search/';

  // Exact labels, compared in lower case. Add your own wording here if your
  // Instagram is not in English.
  const SUGGESTED_LABELS = ['suggested for you', 'suggested posts', 'suggested reels'];
  const AD_LABELS = ['sponsored', 'ad'];
  const FOLLOW_LABELS = ['follow'];

  // ---- Address rules (no page access, so they are easy to test) ----

  function isFollowing(search) {
    return new URLSearchParams(search).get('variant') === 'following';
  }

  // The id of the single reel an address points at, or null.
  // Matches /reel/ID/, /reels/ID/ and /username/reel/ID/, but not /reels/audio/123/.
  function reelId(path) {
    const m = /^\/(?:[\w.]+\/)?reels?\/([\w-]{5,})(?:\/|$)/.exec(path);
    return m && m[1] !== 'audio' ? m[1] : null;
  }

  // Where an address should go instead, or null to leave it alone.
  function redirectFor(path, search, settings) {
    const home = settings.followingFeed ? FOLLOWING_URL : '/';
    if (path === '/' && settings.followingFeed && !isFollowing(search)) return FOLLOWING_URL;
    if (settings.blockReels && /^\/reels(\/|$)/.test(path) && !reelId(path)) return home;
    if (settings.blockExplore) {
      // The search box lives under Explore, so go to it and skip the grid.
      if (/^\/explore\/?$/.test(path)) return SEARCH_URL;
      if (/^\/explore\/people(\/|$)/.test(path)) return home;
    }
    return null;
  }

  // ---- Page rules ----

  function start(initialSettings) {
    let settings = { ...DEFAULTS, ...initialSettings };
    if (settings.storiesView) settings.followingFeed = false; // stories are only on the normal home page
    const store = {
      get(key) { try { return JSON.parse(sessionStorage.getItem(key)); } catch { return null; } },
      set(key, value) { try { sessionStorage.setItem(key, JSON.stringify(value)); } catch { /* storage blocked */ } },
    };

    // Instagram leaves stories off the Following feed. So the app opens the normal
    // home page as well, in a second view with this setting on, and shows only its
    // stories row, placed in a gap at the top of the feed.
    const onStoriesRow = () => settings.storiesView && location.pathname === '/';

    // If Instagram keeps undoing a redirect, give up for a minute rather than
    // reloading forever. The page rules below still filter whatever is shown.
    function go(target) {
      const now = Date.now();
      const recent = (store.get('quietfeed.redirects') || []).filter((r) => now - r.at < 60000);
      if (recent.filter((r) => r.to === target).length >= 4) return false;
      recent.push({ to: target, at: now });
      store.set('quietfeed.redirects', recent);
      location.replace(target);
      return true;
    }

    // -- Style sheet --
    const sheet = new CSSStyleSheet();
    function applyStyles() {
      let css = `
        [data-quietfeed-hidden] {
          visibility: hidden !important; height: 0 !important; min-height: 0 !important;
          margin: 0 !important; padding: 0 !important; border: 0 !important; overflow: hidden !important;
        }
        [data-quietfeed-gone] { display: none !important; }
        [data-quietfeed-end] { visibility: hidden !important; height: 160px !important; min-height: 0 !important; overflow: hidden !important; position: relative !important; }
        [data-quietfeed-end="nudge"] { height: 250vh !important; }
        [data-quietfeed-end="done"] { height: 60vh !important; }
        [data-quietfeed-end]::before {
          content: "Looking for posts you haven't seen"; visibility: visible;
          position: absolute; top: 64px; left: 24px; right: 24px; text-align: center; font: 16px/1.5 system-ui, sans-serif;
        }
        [data-quietfeed-end="done"]::before { content: "You're all caught up. Tap here to show posts you've already seen."; }
        #quietfeed-badge {
          position: fixed; z-index: 2147483647; top: 72px; left: 50%; transform: translateX(-50%); pointer-events: none;
          padding: 6px 14px; border-radius: 16px; background: #000000b3; color: #fff; font: 600 15px system-ui, sans-serif;
        }
        #quietfeed-zoom {
          position: fixed; z-index: 2147483647; margin: 0; max-width: none; max-height: none; pointer-events: none;
          box-shadow: 0 0 0 200vmax #00000099;
        }
        [data-quietfeed-ad] body { visibility: hidden !important; }
        [data-quietfeed-ad] { background: #000 !important; }
        html[data-quietfeed-stories] { overflow: hidden !important; }
        [data-quietfeed-stories] article, [data-quietfeed-rest], [data-quietfeed-watched] { display: none !important; }
        [data-quietfeed-row] {
          position: fixed !important; inset: 0 0 auto 0 !important; margin: 0 !important; transform: none !important;
        }
        [data-quietfeed-gap] { margin-top: var(--quietfeed-gap) !important; }
        [data-quietfeed-locked] { overflow-y: hidden !important; overscroll-behavior: contain !important; }
      `;
      if (settings.blockReels) css += 'a[href="/reels/"], a[href="/reels"] { display: none !important; }';
      sheet.replaceSync(css);
    }
    function keepStyles() {
      if (!document.adoptedStyleSheets.includes(sheet)) {
        document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
      }
    }

    // -- Address watching --
    let queued = false; // a page scan is already on its way
    let lastHref = '';
    let openReel = null; // the reel this page was opened for
    let chosenAt = 0; // when the person last clicked a link or went back or forward

    function checkAddress() {
      if (location.href === lastHref) return;
      lastHref = location.href;
      queueScan();
      const target = redirectFor(location.pathname, location.search, settings);
      if (target && go(target)) return;

      const id = reelId(location.pathname);
      const drifted = settings.blockReels && openReel && id && id !== openReel;
      if (drifted && Date.now() - chosenAt > 1500 && go(`/reel/${openReel}/`)) return;
      openReel = id;
    }

    // -- Feed clean-up --
    const text = (el) => (el.textContent || '').trim().toLowerCase();

    // Small elements whose whole text is one of the labels.
    function labelled(scope, labels) {
      return [...scope.querySelectorAll('span, h2, h3, h4, div[role="button"], button, a')]
        .filter((el) => el.childElementCount <= 1 && labels.includes(text(el)));
    }

    function postId(article) {
      const link = article.querySelector('a[href*="/p/"], a[href*="/reel/"]');
      return link && /\/(?:p|reel)\/([\w-]+)/.exec(link.getAttribute('href'))?.[1];
    }

    // Posts you have seen, newest last, kept on this phone only. A post counts once
    // it filled a good part of the screen for a moment and you then scrolled past
    // it yourself. Posts that move while the page loads must never count.
    // What was seen before this page loaded is hidden. The rest stays until you refresh.
    const seenKey = 'quietfeed.seen.v3';
    // Lists from earlier versions, which had posts in them that nobody had seen.
    try { ['quietfeed.seenPosts', 'quietfeed.seen.v2'].forEach((old) => localStorage.removeItem(old)); } catch { /* blocked */ }
    const readSeen = () => { try { return JSON.parse(localStorage.getItem(seenKey)) || []; } catch { return []; } };
    const seenBefore = new Set(readSeen());
    const seenNow = new Set();
    const lookedAt = new Map(); // post id: how many checks found it in view
    const LOOKS = 3;
    const LOOK_EVERY = 250; // milliseconds
    let scrolledByHand = false;
    let showSeen = false; // set by tapping the "caught up" note

    // True once the post's picture or video has arrived. Until then there is
    // nothing to see, and the post is much shorter than it will be.
    function hasLoaded(article) {
      return [...article.querySelectorAll('img, video')].some((media) => media.offsetWidth > window.innerWidth * 0.5
        && (media.matches('img') ? media.complete && media.naturalWidth > 0 : media.readyState >= 2));
    }

    function watchPosts() {
      if (location.pathname !== '/' || settings.storiesView || !settings.hideSeenPosts) return;
      if (document.visibilityState !== 'visible') return;
      const scrolled = scrolledByHand && window.scrollY > 0;
      const screen = window.innerHeight;
      let added = false;
      for (const article of document.querySelectorAll('article:not([data-quietfeed-hidden], [data-quietfeed-end])')) {
        const box = article.getBoundingClientRect();
        if (box.height < 50 || box.top > screen) continue;
        const id = postId(article);
        if (!id || seenNow.has(id)) continue;
        const showing = Math.min(box.bottom, screen) - Math.max(box.top, 0);
        const looks = lookedAt.get(id) ?? 0;
        if (looks < LOOKS && showing >= Math.min(box.height, screen) * 0.5 && hasLoaded(article)) lookedAt.set(id, looks + 1);
        if (scrolled && box.bottom < screen * 0.4 && lookedAt.get(id) >= LOOKS) {
          seenNow.add(id);
          added = true;
        }
      }
      if (!added) return;
      const all = [...new Set([...readSeen(), ...seenNow])].slice(-2000);
      try { localStorage.setItem(seenKey, JSON.stringify(all)); } catch { /* storage full or blocked */ }
    }

    // Checking a post is slow work on a phone, so each is checked again only after
    // something inside it changed.
    const checked = new WeakMap(); // article: { id, unwanted }
    function check(article) {
      let hide = !settings.showFeedReels && !!article.querySelector('a[href*="/reel/"]');
      if (!hide && settings.hideSuggested) {
        // Only look at the header, above the picture, so captions never match.
        const media = article.querySelector('video, ul img, img[srcset], img[style*="object-fit"]');
        const labels = [...SUGGESTED_LABELS, ...AD_LABELS];
        // "Follow" means you do not follow them. The Following feed is already
        // limited to people you follow, and there it can just be a co-author.
        if (!isFollowing(location.search)) labels.push(...FOLLOW_LABELS);
        hide = labelled(article, labels).some(
          (el) => !media || el.compareDocumentPosition(media) & Node.DOCUMENT_POSITION_FOLLOWING);
      }
      const result = { id: postId(article), unwanted: hide, address: location.search };
      checked.set(article, result);
      return result;
    }

    function cleanFeed() {
      if (location.pathname !== '/' || onStoriesRow()) return;
      const articles = [...document.querySelectorAll('article')];
      const last = articles.at(-1);
      if (articles.length && last !== newestPost) {
        newestPost = last;
        lastArrival = Date.now();
      }
      for (const article of articles) {
        let known = checked.get(article);
        if (known?.address !== location.search) known = check(article);
        const { id, unwanted } = known;
        const seen = settings.hideSeenPosts && !showSeen && !!id && seenBefore.has(id);
        const isEnd = seen && article === last && feedEnd;
        if (isEnd) article.setAttribute('data-quietfeed-end', feedEnd);
        else article.removeAttribute('data-quietfeed-end');
        article.toggleAttribute('data-quietfeed-hidden', !isEnd && (unwanted || seen));
      }
    }

    // When you reach the end of what is loaded and it finishes with seen posts, wait
    // for Instagram to load older ones. Hidden posts take no space, so Instagram may
    // not notice that it should load more: nudge it by moving the end of the page.
    const GIVE_UP_AFTER = 8000;
    let newestPost = null;
    let lastArrival = 0;
    let feedEnd = ''; // '', 'looking', 'nudge' or 'done'
    let endReached = 0; // when the end of the page came into view

    function findUnseen() {
      if (location.pathname !== '/' || onStoriesRow() || document.visibilityState !== 'visible') return;
      const articles = [...document.querySelectorAll('article')];
      const lastShown = articles.findLast((el) => !el.matches('[data-quietfeed-hidden], [data-quietfeed-end]'));
      const last = articles.at(-1);
      const nearEnd = !lastShown || lastShown.getBoundingClientRect().bottom < window.innerHeight * 1.5;
      const page = document.scrollingElement;
      // Instagram loads more only once its loader, below the last post, is on screen.
      const atEnd = last && (last.getBoundingClientRect().bottom + 60 < window.innerHeight
        || page.scrollTop + window.innerHeight > page.scrollHeight - 10);
      if (feedEnd !== 'nudge') endReached = atEnd ? endReached || Date.now() : 0;
      const waited = endReached ? Date.now() - Math.max(lastArrival, endReached) : 0;
      const before = feedEnd;
      if (!last || last === lastShown || !nearEnd || !seenBefore.has(checked.get(last)?.id)) feedEnd = '';
      else if (waited > GIVE_UP_AFTER) feedEnd = 'done';
      else feedEnd = before === 'looking' && endReached ? 'nudge' : 'looking';
      if (feedEnd !== before) cleanFeed();
      if (feedEnd === 'nudge') window.dispatchEvent(new Event('scroll'));
    }


    // "Suggested for you" boxes that are not posts.
    let outsideChanged = true;
    function cleanSuggestions() {
      if (!outsideChanged || !settings.hideSuggested || location.pathname !== '/' || onStoriesRow()) return;
      outsideChanged = false;
      for (const label of labelled(document, SUGGESTED_LABELS)) {
        if (!label.closest('article, [data-quietfeed-gone]')) suggestionBlock(label)?.setAttribute('data-quietfeed-gone', '');
      }
    }

    // The largest box around a "Suggested for you" heading that holds nothing
    // you want to keep.
    function suggestionBlock(label) {
      const keep = 'article, nav, main, input, textarea, a[href="/"], a[href^="/direct/"], a[href^="/stories/"]';
      let box = label;
      while (box.parentElement && box.parentElement !== document.body
        && !box.parentElement.matches(keep) && !box.parentElement.querySelector(keep)) {
        box = box.parentElement;
      }
      return box;
    }

    // -- Stories --
    const CIRCLE = 'a[href^="/stories/"], canvas, [aria-label*="story" i]';
    const FEED_CONTENT = 'article, video, a[href^="/p/"], a[href*="/reel/"]';

    // The row of story circles: the largest box around the first circle that
    // holds no posts.
    function findStoriesRow(main) {
      const circle = [...main.querySelectorAll(CIRCLE)]
        .find((el) => !el.closest('article'));
      if (!circle) return null;
      let row = circle;
      while (row.parentElement !== main && !row.parentElement.querySelector(FEED_CONTENT)) row = row.parentElement;
      return row;
    }

    // "Story by name, seen" says so in words. Otherwise look at the ring: Instagram
    // draws it in color for new stories and in gray for watched ones.
    function isWatched(circle) {
      const label = circle.closest('[aria-label]')?.getAttribute('aria-label')
        ?? circle.querySelector('[aria-label]')?.getAttribute('aria-label') ?? '';
      if (/\b(not seen|unseen)\b/i.test(label)) return false;
      if (/\bseen\b/i.test(label)) return true;
      const canvas = circle.matches('canvas') ? circle : circle.querySelector('canvas');
      if (!canvas?.width || !canvas.height) return false;
      let drawn = false;
      try {
        const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
        for (let i = 0; i < data.length; i += 4) {
          if (data[i + 3] < 128) continue;
          drawn = true;
          if (Math.max(data[i], data[i + 1], data[i + 2]) - Math.min(data[i], data[i + 1], data[i + 2]) > 60) return false;
        }
      } catch { return false; }
      return drawn; // nothing drawn yet: keep showing it
    }

    const startedAt = Date.now();

    // Hides watched stories, and says whether any others are left.
    function cleanStories(row) {
      const circles = [...row.querySelectorAll(CIRCLE)].filter((el) => !el.parentElement.closest(CIRCLE));
      const watched = settings.hideSeenStories ? circles.filter(isWatched) : [];
      const tiles = watched.map((circle) => {
        let tile = circle;
        while (tile.parentElement !== row && !circles.some((c) => c !== circle && tile.parentElement.contains(c))) tile = tile.parentElement;
        return tile;
      }).filter((tile) => !circles.some((c) => !watched.includes(c) && tile.contains(c)));
      markOnly('data-quietfeed-watched', tiles);
      return circles.length > watched.length;
    }

    // Marks exactly these elements with an attribute, and unmarks any others.
    function markOnly(name, elements) {
      for (const el of document.querySelectorAll(`[${name}]`)) if (!elements.includes(el)) el.removeAttribute(name);
      for (const el of elements) if (!el.hasAttribute(name)) el.setAttribute(name, '');
    }

    // In the stories view: pin the row to the top and hide everything around it.
    // Hiding the whole feed, not only its posts, also stops it loading more.
    function showOnlyStories() {
      if (!settings.storiesView) return;
      const active = onStoriesRow();
      document.documentElement.toggleAttribute('data-quietfeed-stories', active);
      const main = active && document.querySelector('main, [role="main"]');
      const row = main && findStoriesRow(main);
      const rest = [];
      for (let el = row; el && el !== document.body; el = el.parentElement) {
        rest.push(...[...el.parentElement.children].filter((other) => other !== el));
      }
      markOnly('data-quietfeed-rest', rest);
      markOnly('data-quietfeed-row', row ? [row] : []);
      if (!active) return;
      // Until the posts load, the box can still include Instagram's placeholders.
      const height = row && cleanStories(row) ? row.getBoundingClientRect().height : 0;
      const settled = row && height < 250;
      // Give the row a few seconds to load before saying there is none.
      if (!settled && Date.now() - startedAt < 4000) return void setTimeout(queueScan, 1000);
      tellApp({ storiesHeight: settled ? height : 0 });
    }

    // In the feed: leave a gap above the first post for the stories row, and tell
    // the app where it is, and how far down Instagram's fixed top bar reaches.
    let gap = 0;
    function makeGap() {
      if (settings.storiesView) return;
      const list = location.pathname === '/' && document.querySelector('article')?.parentElement;
      document.documentElement.style.setProperty('--quietfeed-gap', `${gap}px`);
      markOnly('data-quietfeed-gap', list && gap ? [list] : []);
      const bar = list && document.elementsFromPoint(window.innerWidth / 2, 1)
        .find((el) => /fixed|sticky/.test(getComputedStyle(el).position) && el.offsetHeight < window.innerHeight * 0.3);
      tellApp({
        gap,
        // The gap ends where the list begins. -1 means there is no feed to show it on.
        gapTop: list ? list.getBoundingClientRect().top + window.scrollY - gap : -1,
        barBottom: bar ? Math.max(0, bar.getBoundingClientRect().bottom) : 0,
      });
    }

    // -- Ads between stories --
    // Hides the ad and moves on, the way a tap on the right side would, or on the
    // left side if you were going back. Gives up after a few tries, so an ad that
    // cannot be skipped just plays.
    let tries = 0;
    let goingBack = false; // which way to leave the ad on screen now
    let wentBackAt = 0; // when you, or a skip on your behalf, last went back
    let storyTouch = null;

    // Notices taps on the left third, and swipes to the previous person.
    function watchStoryTouch(event) {
      if (!event.isTrusted || !location.pathname.startsWith('/stories/')) return;
      const { clientX: x, clientY: y } = event.changedTouches[0];
      if (event.type === 'touchstart') {
        storyTouch = { x, y };
        return;
      }
      if (!storyTouch) return;
      const across = x - storyTouch.x;
      const tapped = Math.hypot(across, y - storyTouch.y) < 15;
      const button = event.target.closest?.('button, [role="button"]');
      const label = button?.getAttribute('aria-label') ?? button?.querySelector('[aria-label]')?.getAttribute('aria-label');
      let back = tapped ? x < window.innerWidth / 3 : across > 40;
      if (tapped && label === 'Next') back = false;
      if (tapped && label === 'Previous') back = true;
      wentBackAt = back ? Date.now() : 0;
      storyTouch = null;
    }

    function onScreen(el) {
      const box = el.getBoundingClientRect();
      const x = box.left + box.width / 2;
      return box.width > 0 && x > 0 && x < window.innerWidth && box.top >= 0 && box.top < window.innerHeight;
    }
    function skipStoryAd() {
      const ad = settings.skipStoryAds && location.pathname.startsWith('/stories/')
        && labelled(document, AD_LABELS).some(onScreen); // the next story can be waiting off screen
      // Only an ad that follows right after going back is left backwards. If a story
      // simply ends and an ad comes next, the way is forward.
      if (ad && tries === 0) goingBack = Date.now() - wentBackAt < 1500;
      tries = ad ? tries + 1 : 0;
      const trying = ad && tries <= 8;
      document.documentElement?.toggleAttribute('data-quietfeed-ad', trying);
      if (!trying) return;
      if (goingBack) wentBackAt = Date.now(); // there may be another ad before this one
      const arrow = document.querySelector(goingBack ? '[aria-label="Previous"]' : '[aria-label="Next"]');
      if (arrow) {
        (arrow.closest('button, [role="button"]') ?? arrow).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        return;
      }
      const at = { clientX: window.innerWidth * (goingBack ? 0.1 : 0.9), clientY: window.innerHeight * 0.5 };
      // The page is hidden, which makes it untouchable, so show it just to look.
      document.documentElement.removeAttribute('data-quietfeed-ad');
      const target = document.elementFromPoint(at.clientX, at.clientY);
      document.documentElement.setAttribute('data-quietfeed-ad', '');
      if (!target || target.closest('a[href]')) return;
      for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
        const Kind = type.startsWith('pointer') ? PointerEvent : MouseEvent;
        target.dispatchEvent(new Kind(type, { bubbles: true, cancelable: true, ...at }));
      }
    }

    let lastTold = '';
    function tellApp(facts) {
      const message = JSON.stringify(facts);
      if (message === lastTold || !window.quietFeedApp) return;
      lastTold = message;
      window.quietFeedApp.postMessage(message);
    }

    // Below a single post, Instagram shows a grid of more posts. Hide those tiles.
    function cleanSinglePost() {
      const here = /^\/(?:[\w.]+\/)?(?:p|reels?)\/([\w-]+)/.exec(location.pathname);
      if (!here) return;
      // When a post opens over a profile, the tiles behind it belong to the profile.
      if (document.querySelector('[role="dialog"]')) return;
      for (const link of document.querySelectorAll('a[href*="/p/"], a[href*="/reel/"]')) {
        const other = /\/(?:p|reel)\/([\w-]+)/.exec(link.getAttribute('href'));
        const isTile = other && other[1] !== here[1] && link.querySelector('img');
        link.toggleAttribute('data-quietfeed-gone', !!isTile);
      }
    }

    // -- Reel lock --
    // A reel opened from a message appears in a full-height list that snaps from
    // one reel to the next. Find that list and pin it to the reel that was opened.
    let lock = null; // { list, item }

    function findReelList() {
      for (const video of document.querySelectorAll('video')) {
        // A video in a feed post is not in a reel list.
        if (location.pathname === '/' && video.closest('article')) continue;
        if (video.getBoundingClientRect().height < window.innerHeight * 0.4) continue;
        for (let el = video.parentElement; el; el = el.parentElement) {
          const style = getComputedStyle(el);
          const scrolls = /auto|scroll/.test(style.overflowY) || el === lock?.list;
          const snaps = /\by\b|block|both/.test(style.scrollSnapType);
          if ((scrolls || el === document.scrollingElement) && (snaps || (scrolls && isPaged(el)))) return el;
        }
      }
      return null;
    }

    function slides(list) {
      let box = list;
      while (box.childElementCount === 1) box = box.firstElementChild;
      return [...box.children];
    }

    // True when the list is made of at least two screen-high slides.
    function isPaged(list) {
      const tall = slides(list).filter((s) => s.getBoundingClientRect().height > list.clientHeight * 0.7);
      return tall.length >= 2 && tall.some((s) => s.querySelector('video'));
    }

    const topOf = (list) => (list === document.scrollingElement ? 0 : list.getBoundingClientRect().top);

    function lockReel() {
      if (lock && (!lock.list.isConnected || !settings.blockReels)) {
        lock.list.removeAttribute('data-quietfeed-locked');
        lock = null;
      }
      if (lock || !settings.blockReels) return;
      const list = findReelList();
      if (!list) return;
      const distance = (s) => Math.abs(s.getBoundingClientRect().top - topOf(list));
      const item = slides(list).filter((s) => s.offsetHeight).sort((a, b) => distance(a) - distance(b))[0];
      lock = { list, item };
      list.setAttribute('data-quietfeed-locked', '');
      holdReel();
    }

    // Undo any movement, including Instagram's own next and previous buttons.
    function holdReel() {
      if (!lock?.item?.isConnected) return;
      const drift = lock.item.getBoundingClientRect().top - topOf(lock.list);
      if (Math.abs(drift) > 1) lock.list.scrollBy({ top: drift, behavior: 'instant' });
    }

    // Comments inside a locked reel must still scroll.
    function hasInnerScroller(target) {
      for (let el = target; el instanceof Element && el !== lock.list; el = el.parentElement) {
        if (/auto|scroll/.test(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight + 1) return true;
      }
      return false;
    }

    function blockGesture(event) {
      if (!lock || !lock.list.contains(event.target) || hasInnerScroller(event.target)) return;
      if (event.cancelable) event.preventDefault();
      event.stopPropagation();
    }

    function blockKeys(event) {
      if (!lock || !lock.list.isConnected) return;
      if (!['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End'].includes(event.key)) return;
      if (event.target.closest?.('input, textarea, [contenteditable="true"]')) return;
      event.preventDefault();
      event.stopPropagation();
    }

    // -- Hold for double speed, pinch to zoom --
    // Instagram's app has both, its website has neither. Stories keep their own
    // gesture: holding one pauses it.
    const HOLD_AFTER = 400; // milliseconds
    let hold = null; // { x, y, timer } while waiting, plus { video, rate } once active
    let zoom = null; // { photo, copy, x, y, spread }
    let ignoreClicksUntil = 0; // lifting your fingers must not count as a tap

    // Instagram lays invisible layers over its pictures and videos, so look through them.
    function mediaAt(x, y, tag) {
      return document.elementsFromPoint(x, y).find((el) => el.matches(tag) && el.offsetWidth > window.innerWidth * 0.5);
    }

    function pinchOf(touches) {
      const [a, b] = touches;
      return {
        x: (a.clientX + b.clientX) / 2,
        y: (a.clientY + b.clientY) / 2,
        spread: Math.max(1, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)),
      };
    }

    function claim(event) {
      if (event.cancelable) event.preventDefault();
      event.stopPropagation();
    }

    function onTouchStart(event) {
      if (location.pathname.startsWith('/stories/') || settings.storiesView) return;
      if (event.touches.length === 1) {
        const { clientX: x, clientY: y } = event.touches[0];
        const video = mediaAt(x, y, 'video');
        if (video && !event.target.closest?.('input, textarea, [contenteditable="true"]')) {
          hold = { x, y, timer: setTimeout(() => speedUp(video), HOLD_AFTER) };
        }
        return;
      }
      endHold();
      if (zoom) return claim(event);
      const pinch = event.touches.length === 2 && pinchOf(event.touches);
      const photo = pinch && !mediaAt(pinch.x, pinch.y, 'video') && mediaAt(pinch.x, pinch.y, 'img');
      if (!photo) return;
      claim(event);
      startZoom(photo, pinch);
    }

    function onTouchMove(event) {
      if (zoom && event.touches.length === 2) {
        claim(event);
        const now = pinchOf(event.touches);
        const scale = Math.min(5, Math.max(1, now.spread / zoom.spread));
        zoom.copy.style.transform = `translate(${now.x - zoom.x}px, ${now.y - zoom.y}px) scale(${scale})`;
      } else if (hold?.video) {
        claim(event);
      } else if (hold) {
        const { clientX, clientY } = event.touches[0];
        if (Math.hypot(clientX - hold.x, clientY - hold.y) > 10) endHold(); // a swipe, not a hold
      }
    }

    function onTouchEnd(event) {
      if (hold?.video || zoom) {
        event.stopPropagation();
        ignoreClicksUntil = Date.now() + 400;
      }
      endHold();
      if (event.touches.length < 2) endZoom();
    }

    function speedUp(video) {
      const playing = !video.paused;
      Object.assign(hold, { video, rate: video.playbackRate });
      video.playbackRate = 2;
      showBadge('2x');
      // Instagram may take the press as a request to pause.
      hold.keepPlaying = () => { if (playing && hold?.video === video) video.play().catch(() => {}); };
      video.addEventListener('pause', hold.keepPlaying);
      if (playing && video.paused) hold.keepPlaying();
    }

    function endHold() {
      if (!hold) return;
      clearTimeout(hold.timer);
      const { video, rate, keepPlaying } = hold;
      hold = null;
      if (!video) return;
      video.removeEventListener('pause', keepPlaying);
      video.playbackRate = rate;
      showBadge('');
    }

    function showBadge(label) {
      document.getElementById('quietfeed-badge')?.remove();
      if (!label) return;
      const badge = document.createElement('div');
      badge.id = 'quietfeed-badge';
      badge.textContent = label;
      document.documentElement.append(badge);
    }

    // Zooms a copy that floats above the page, because the real photo is cut off at
    // the edges of its post. Letting go puts it back, as in Instagram's app.
    function startZoom(photo, pinch) {
      const box = photo.getBoundingClientRect();
      const copy = document.createElement('img');
      copy.id = 'quietfeed-zoom';
      copy.src = photo.currentSrc || photo.src;
      copy.style.cssText = `left:${box.left}px; top:${box.top}px; width:${box.width}px; height:${box.height}px;
        object-fit:${getComputedStyle(photo).objectFit}; transform-origin:${pinch.x - box.left}px ${pinch.y - box.top}px;`;
      document.getElementById('quietfeed-zoom')?.remove();
      document.documentElement.append(copy);
      zoom = { photo, copy, ...pinch };
    }

    function endZoom() {
      if (!zoom) return;
      const { copy } = zoom;
      zoom = null;
      copy.style.transition = 'transform 0.2s ease-out';
      copy.style.transform = 'none';
      setTimeout(() => copy.remove(), 220);
    }

    function onClick(event) {
      if (Date.now() < ignoreClicksUntil) return claim(event);
      if (event.target.closest?.('[data-quietfeed-end="done"]')) {
        showSeen = true;
        cleanFeed();
        return;
      }
      const link = event.target.closest?.('a[href]');
      if (!link) return;
      chosenAt = Date.now();
      if (event.button || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const url = new URL(link.href, location.href);
      if (url.origin !== location.origin) return;
      const target = redirectFor(url.pathname, url.search, settings);
      if (!target) return;
      // Go straight to the filtered page instead of flashing the blocked one.
      event.preventDefault();
      event.stopPropagation();
      location.assign(target);
    }

    // -- Wiring --
    function scan() {
      queued = false;
      const nearTop = window.scrollY < window.innerHeight;
      keepStyles();
      checkAddress();
      if (!document.documentElement) return; // the page is still empty
      cleanFeed();
      cleanSuggestions();
      showOnlyStories();
      if (nearTop || location.pathname !== '/') makeGap();
      cleanSinglePost();
      lockReel();
    }
    function queueScan() {
      if (queued) return;
      queued = true;
      setTimeout(scan, 200);
    }

    applyStyles();
    window.addEventListener('click', onClick, true);
    window.addEventListener('keydown', blockKeys, true);
    window.addEventListener('touchstart', watchStoryTouch, { capture: true, passive: true });
    window.addEventListener('touchend', watchStoryTouch, { capture: true, passive: true });
    window.addEventListener('touchstart', onTouchStart, { capture: true, passive: false });
    window.addEventListener('touchmove', onTouchMove, { capture: true, passive: false });
    window.addEventListener('touchend', onTouchEnd, true);
    window.addEventListener('touchcancel', onTouchEnd, true);
    // A long press must not open a menu or start dragging, which would end the hold.
    for (const type of ['contextmenu', 'dragstart']) {
      window.addEventListener(type, (event) => { if (hold || zoom) claim(event); }, true);
    }
    window.addEventListener('wheel', blockGesture, { capture: true, passive: false });
    window.addEventListener('touchmove', blockGesture, { capture: true, passive: false });
    window.addEventListener('scroll', () => {
      holdReel();
      if (gap && window.scrollY < window.innerHeight) queueScan(); // the stories row is in view
    }, true);
    window.addEventListener('resize', queueScan);
    window.addEventListener('resize', holdReel);
    window.addEventListener('popstate', () => { chosenAt = Date.now(); queueScan(); });
    for (const type of ['touchmove', 'wheel']) {
      window.addEventListener(type, () => { scrolledByHand = true; }, { capture: true, passive: true });
    }
    new MutationObserver((changes) => {
      // Clean new posts right away, before they are drawn, so nothing flashes up.
      let postsChanged = false;
      const touched = new Set();
      for (const change of changes) {
        const article = change.target.nodeType === 1 && change.target.closest('article');
        if (article) {
          touched.add(article);
        } else {
          outsideChanged = true;
          postsChanged ||= [...change.addedNodes].some((node) => node.nodeType === 1
            && (node.matches('article') || node.querySelector('article')));
        }
      }
      for (const article of touched) {
        const before = checked.get(article);
        const now = check(article);
        postsChanged ||= before?.id !== now.id || before.unwanted !== now.unwanted;
      }
      if (postsChanged) cleanFeed();
      queueScan();
    }).observe(document, { childList: true, subtree: true });
    // Instagram changes the address without loading a page, so keep an eye on it.
    setInterval(checkAddress, 300);
    setInterval(skipStoryAd, 400);
    setInterval(watchPosts, LOOK_EVERY);
    setInterval(findUnseen, 350);
    scan();

    return {
      // Called by the app once it knows how tall the stories row is.
      setStoriesHeight(height) {
        gap = height;
        lastTold = '';
        queueScan();
      },
      update(changes) {
        settings = { ...settings, ...changes };
        document.querySelectorAll('[data-quietfeed-hidden], [data-quietfeed-gone], [data-quietfeed-end]').forEach((el) => {
          el.removeAttribute('data-quietfeed-hidden');
          el.removeAttribute('data-quietfeed-gone');
          el.removeAttribute('data-quietfeed-end');
        });
        document.querySelectorAll('article').forEach((article) => checked.delete(article));
        outsideChanged = true;
        applyStyles();
        lastHref = '';
        scan();
      },
    };
  }

  root.QuietFeed = {
    DEFAULTS,
    redirectFor,
    reelId,
    start(settings) { return (root.QuietFeed.page = start(settings)); },
  };
})(globalThis);
