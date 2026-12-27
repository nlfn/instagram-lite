# Quiet Feed

An Android app that shows the real instagram.com, cut down to the people you follow.
It is a personal project and is not connected to Instagram or Meta.

## What it does

- Opens your Following feed instead of the mixed home feed.
- Shows new stories from people you follow at the top of the feed, and skips the ads between them.
- After a refresh, leaves out stories you watched and posts you scrolled past. The list of posts stays on your phone.
- Hides ads and "Suggested for you" posts.
- Plays a reel at double speed while you hold your finger on it, and zooms a photo while you pinch it.
- Removes the Reels tab and the Explore grid. Searching for people still works.
- Plays a reel from your feed, a message or a link, and stops you scrolling to the next one.

You log in on Instagram's own page inside the app. The app has no server, and never reads your password or messages.

## Install

1. On your phone, open the [latest release](https://github.com/nlfn/instagram-lite/releases/latest) in Chrome and download `quiet-feed.apk`.
2. Open the download. Android asks you to allow installs from Chrome the first time.
3. Open Quiet Feed and log in with your Instagram username and password. "Log in with Facebook" may not work, because Facebook restricts logins inside apps like this one.

To open Instagram links in Quiet Feed, go to Android Settings > Apps > Quiet Feed > Open by default > Add link, and tick the Instagram addresses. If the official Instagram app is installed, turn off its links on the same screen.

## Update

The app looks for a new release once a day when it starts, and offers to install it. You stay logged in. The first time, Android asks you to allow installs from Quiet Feed.

To check by hand, or to change what is hidden, press and hold the app icon and tap Settings.

## Limits

- There are no notifications for messages or likes.
- Instagram changes its pages often, so a rule can stop working until it is updated.
- The labels it looks for are in English.
- Skipping a story ad can take a moment, and some ads may not be skippable.

## Working on it

- `rules/filter.js` holds all the filtering rules.
- `android/` holds the app.
- `npm install`, `npx playwright install chromium` and `npm test` check the rules against stand-in pages.

Every push to `main` that changes the app or its rules tests, builds, signs and publishes a new release. The signing key is stored as the repository secrets `KEYSTORE_BASE64` and `KEYSTORE_PASSWORD`.

Never commit the signing key, and keep a backup of it. Without that key, an update cannot install over the existing app.
