const { execFileSync } = require('node:child_process');
const { accessSync } = require('node:fs');
const path = require('node:path');
const { version } = require('../package.json');

const app = path.resolve(__dirname, '../src-tauri/target/release/bundle/macos/Math Workspace.app');
const contents = path.join(app, 'Contents');
const plist = path.join(contents, 'Info.plist');
const node = path.join(contents, 'MacOS', 'math-workspace-node');

execFileSync('codesign', ['--verify', '--deep', '--strict', app], { stdio: 'inherit' });
const appVersion = execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Print CFBundleShortVersionString', plist], { encoding: 'utf8' }).trim();
if (appVersion !== version) throw new Error(`Expected app version ${version}, found ${appVersion}.`);

// Running JavaScript (rather than only --version) also detects a missing JIT entitlement.
const runtime = JSON.parse(execFileSync(node, ['-e', 'process.stdout.write(JSON.stringify({version: process.version, arch: process.arch}))'], { encoding: 'utf8' }));
accessSync(path.join(contents, 'Resources', 'runtime', 'licenses', `node-${runtime.version}.txt`));
console.log(`Verified Math Workspace ${appVersion} and executable Node runtime ${runtime.version} (${runtime.arch}).`);
