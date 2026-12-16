// Publishes the version in package.json: tags this commit and pushes the tag. GitHub Actions then builds the release, and installed copies update themselves from it.
// Usage: change "version" in package.json and app/Cargo.toml, commit, then: npm run release
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'

const { version } = JSON.parse(fs.readFileSync('package.json', 'utf8'))
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim()
if (!fs.readFileSync('app/Cargo.toml', 'utf8').includes(`version = "${version}"`)) throw new Error(`app/Cargo.toml is not at ${version}`)
if (git('status', '--porcelain')) throw new Error('Commit your changes first')
git('push', 'origin', 'HEAD')
git('tag', `v${version}`)
git('push', 'origin', `v${version}`)
console.log(`Tagged v${version}. Watch the build with: gh run watch`)
