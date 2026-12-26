/*
 * Quiet Feed: the rules the Android app loads into Instagram's pages. They only
 * hide, redirect and lock things on the page you already have open. They make
 * no network requests and never read your password, cookies or messages.
 */
(function (root) {
  'use strict';

  const DEFAULTS = {
    followingFeed: true, // always open the Following feed instead of the mixed home feed
    hideSuggested: true, // hide ads and "Suggested for you" if any still appear
    hideFeedReels: true, // hide reels in the feed, even from people you follow
    blockReels: true, // no Reels tab, and a reel you open cannot be scrolled to another
    blockExplore: true, // no Explore grid (searching for people still works)
  };

  const FOLLOWING_URL = '/?variant=following';
  const SEARCH_URL = '/explore/search/';
  // Instagram leaves stories off the Following feed, so they get a page of their
  // own: the normal home page with everything except the stories row hidden.
  const STORIES_URL = '/?quietfeed=stories';

  // Exact labels, compared in lower case. Add your own wording here if your
  // Instagram is not in English.
  const SUGGESTED_LABELS = ['suggested for you', 'suggested posts', 'suggested reels'];
  const AD_LABELS = ['sponsored', 'ad'];
  const FOLLOW_LABELS = ['follow'];

  // ---- Address rules (no page access, so they are easy to test) ----

  function isFollowing(search) {
    return new URLSearchParams(search).get('variant') === 'following';
  }

  function isStories(search) {
    return new URLSearchParams(search).get('quietfeed') === 'stories';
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
    if (path === '/' && settings.followingFeed && !isFollowing(search) && !isStories(search)) return FOLLOWING_URL;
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
    const store = {
      get(key) { try { return JSON.parse(sessionStorage.getItem(key)); } catch { return null; } },
      set(key, value) { try { sessionStorage.setItem(key, JSON.stringify(value)); } catch { /* storage blocked */ } },
    };

    // True for as long as this page is open, because Instagram may tidy up the
    // address, and returns to plain "/" when a story is closed.
    const openedForStories = location.pathname === '/' && isStories(location.search);
    const onStoriesPage = () => openedForStories && settings.followingFeed && location.pathname === '/';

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
        [data-quietfeed-stories] main article, [data-quietfeed-rest] { display: none !important; }
        #quietfeed-button {
          position: fixed; z-index: 2147483647; right: 12px; bottom: calc(64px + env(safe-area-inset-bottom));
          min-height: 48px; padding: 0 20px; border: 1px solid #ffffff40; border-radius: 24px;
          background: #1f4d45; color: #fff; font: 600 15px system-ui, sans-serif;
        }
        #quietfeed-empty { position: fixed; top: 40%; left: 0; right: 0; text-align: center; font: 16px system-ui, sans-serif; }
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
      if (target && !onStoriesPage() && go(target)) return;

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

    function cleanFeed() {
      if (location.pathname !== '/' || onStoriesPage()) return;
      for (const article of document.querySelectorAll('article')) {
        let hide = settings.hideFeedReels && !!article.querySelector('a[href*="/reel/"]');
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
        article.toggleAttribute('data-quietfeed-hidden', hide);
      }
      if (settings.hideSuggested) {
        for (const label of labelled(document, SUGGESTED_LABELS)) {
          if (!label.closest('article, [data-quietfeed-gone]')) suggestionBlock(label)?.setAttribute('data-quietfeed-gone', '');
        }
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
    const FEED_CONTENT = 'article, video, a[href^="/p/"], a[href*="/reel/"]';

    // The row of story circles: the largest box around the first circle that
    // holds no posts.
    function findStoriesRow(main) {
      const circle = [...main.querySelectorAll('a[href^="/stories/"], canvas, [aria-label*="story" i]')]
        .find((el) => !el.closest('article'));
      if (!circle) return null;
      let row = circle;
      while (row.parentElement !== main && !row.parentElement.querySelector(FEED_CONTENT)) row = row.parentElement;
      return row;
    }

    function showOnlyStories() {
      const active = onStoriesPage();
      document.documentElement.toggleAttribute('data-quietfeed-stories', active);
      const rest = new Set();
      const main = active && document.querySelector('main, [role="main"]');
      const row = main && findStoriesRow(main);
      // Hiding the whole feed, not only its posts, also stops it loading more.
      for (let el = row; el && el !== main; el = el.parentElement) {
        for (let next = el.nextElementSibling; next; next = next.nextElementSibling) rest.add(next);
      }
      for (const el of document.querySelectorAll('[data-quietfeed-rest]')) {
        if (!rest.has(el)) el.removeAttribute('data-quietfeed-rest');
      }
      rest.forEach((el) => el.setAttribute('data-quietfeed-rest', ''));
      showExtra('p', 'quietfeed-empty', active && !row && waitedForStories ? 'No stories to show right now' : '');
    }
    let waitedForStories = false;
    if (openedForStories) setTimeout(() => { waitedForStories = true; queueScan(); }, 10000);

    // Switches between the feed and the stories page. Hidden until you are logged in.
    function showButton() {
      const loggedIn = document.querySelector('a[href^="/direct/"], a[href="/reels/"], article');
      const wanted = settings.followingFeed && location.pathname === '/' && loggedIn;
      const button = showExtra('button', 'quietfeed-button', wanted ? (onStoriesPage() ? 'Back to feed' : 'Stories') : '');
      if (button) button.onclick = () => location.assign(onStoriesPage() ? FOLLOWING_URL : STORIES_URL);
    }

    // Adds, updates or removes one of our own elements. They sit outside <body>
    // so that Instagram's code never touches them.
    function showExtra(tag, id, label) {
      let el = document.getElementById(id);
      if (!label) return void el?.remove();
      if (!el) {
        el = document.createElement(tag);
        el.id = id;
        document.documentElement.append(el);
      }
      if (el.textContent !== label) el.textContent = label;
      return el;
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

    function onClick(event) {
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
      keepStyles();
      checkAddress();
      if (!document.documentElement) return; // the page is still empty
      cleanFeed();
      showOnlyStories();
      showButton();
      cleanSinglePost();
      lockReel();
    }
    function queueScan() {
      if (queued) return;
      queued = true;
      setTimeout(scan, 100);
    }

    applyStyles();
    window.addEventListener('click', onClick, true);
    window.addEventListener('keydown', blockKeys, true);
    window.addEventListener('wheel', blockGesture, { capture: true, passive: false });
    window.addEventListener('touchmove', blockGesture, { capture: true, passive: false });
    window.addEventListener('scroll', holdReel, true);
    window.addEventListener('resize', holdReel);
    window.addEventListener('popstate', () => { chosenAt = Date.now(); queueScan(); });
    new MutationObserver(queueScan).observe(document, { childList: true, subtree: true });
    // Instagram changes the address without loading a page, so keep an eye on it.
    setInterval(checkAddress, 300);
    scan();

    return {
      update(changes) {
        settings = { ...settings, ...changes };
        document.querySelectorAll('[data-quietfeed-hidden], [data-quietfeed-gone]').forEach((el) => {
          el.removeAttribute('data-quietfeed-hidden');
          el.removeAttribute('data-quietfeed-gone');
        });
        applyStyles();
        lastHref = '';
        scan();
      },
    };
  }

  root.QuietFeed = { DEFAULTS, start, redirectFor, reelId };
})(globalThis);
