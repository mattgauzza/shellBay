# Contributing

Thanks for helping out. Issues and pull requests are welcome.

```
npm install
npm test             # the parts without a window
npm run test:app     # the real window, with real key presses
npm run typecheck
```

[Work on it](README.md#work-on-it) in the README explains what you need and how the code is laid out. Keep changes small and focused, match the style around them and add a test when you fix a bug.

Some rules the code keeps to:

- Files that belong to Claude, Codex and Copilot are only read. The one exception is putting back a Claude chat that Claude deleted.
- A folder, title or chat ID is never joined into a command line.
- Nothing is sent anywhere, apart from asking GitHub for a newer version.

## Releases

Change `version` in `package.json` and `app/Cargo.toml`, commit and run `npm run release`. GitHub Actions builds the installer, signs the update and publishes the release. Installed copies then update themselves. If a build fails, rerun the failed job from the Actions tab.
