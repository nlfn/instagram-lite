# Quiet Feed

An Android app that shows the real instagram.com, cut down to the people you follow.
It is a personal project and is not connected to Instagram or Meta.

## What it does

- Opens your Following feed instead of the mixed home feed.
- Hides ads, "Suggested for you" posts, and reels in the feed.
- Removes the Reels tab and the Explore grid. Searching for people still works.
- Plays a reel that someone sends you or that you open from a link, and stops you scrolling to the next one.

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

## Working on it

- `rules/filter.js` holds all the filtering rules.
- `android/` holds the app.
- `npm install`, `npx playwright install chromium` and `npm test` check the rules against stand-in pages.

To publish a new version, build with the next number and the signing key, then attach the APK to a GitHub release tagged with the same number, such as `v2`:

```
export QUIETFEED_KEYSTORE=/path/to/release.jks QUIETFEED_KEYSTORE_PASSWORD=...
cd android
gradle :app:assembleRelease -PbuildNumber=2 -PupdateRepo=nlfn/instagram-lite
```

Never commit the signing key, and keep a backup of it. Without that key, an update cannot install over the existing app.
