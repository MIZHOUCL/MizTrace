# Third-party notices

MizTrace is available under the [MIT License](./LICENSE). The components and
materials listed below retain their own copyright notices and licenses.

## Vue

The vendored `web/vendor/vue.global.prod.js` identifies Vue v3.4.27,
Copyright (c) 2018-present Yuxi (Evan) You and Vue contributors, under MIT.
Its copyright and license header is retained. The MIT text below applies to Vue
with that copyright notice.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## Desktop runtime and dependencies

Electron and Chromium retain the license files supplied with their runtime,
including `LICENSE` and `LICENSES.chromium.html` in the Windows distribution.
These files must not be replaced with MizTrace's license. The bundled Node
runtime retains its full notice at `resources/runtime/NODE-LICENSE`
(`Contents/Resources/runtime/NODE-LICENSE` on Mac). Dependencies retain their
own license files and notices. Build dependencies in `desktop/package-lock.json`
keep their original license metadata; changing MizTrace's metadata does not
relicense them.

## Redaction rules attribution

The comment in `src/ai/redact.js` credits the MIT-licensed
`brianruggieri/obsidian-daily-digest` project as a reference for redaction rules.
The original project retains its MIT license.
