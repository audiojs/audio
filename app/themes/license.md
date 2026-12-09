The colour themes VS Code ships with, as it ships them: [microsoft/vscode](https://github.com/microsoft/vscode), `extensions/theme-*/themes`, at commit 367deb3266 of its main branch. `vscode-colors.json`: VS Code's colours and their defaults as VS Code 1.143.1 registers them (`registerColor`, `src/vs/platform/theme/common/colors/*.ts`, `src/vs/workbench/common/theme.ts` and the rest), read out of its workbench: 906 of its 923, all but 17 of the diff and merge editors' made from constants of their own; `screen.json` and `paper.json` are this editor's own.

MIT License

Copyright (c) 2015 - present Microsoft Corporation

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
