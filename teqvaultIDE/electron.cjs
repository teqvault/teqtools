const { app, BrowserWindow, Menu, ipcMain, dialog, protocol, net } = require('electron')
const path = require('path')
const fs = require('fs')
const os = require('os')
const url = require('url')
const { spawn } = require('child_process')
// Wraps the system `git` binary (not bundled — the user's machine needs git
// on PATH, same as any other IDE's git integration). Already listed in
// package.json's dependencies (was previously unused dead weight); safe for
// electron-builder to pack since it's pure JS, no native/prebuilt-binary
// concerns like node-pty would have had.
const simpleGit = require('simple-git')
// Was `require('electron-is-dev')` — that package is a devDependency, and
// electron-builder only bundles `dependencies` into the packaged app.asar,
// so this require() 404'd at runtime in the built .exe ("Cannot find
// module 'electron-is-dev'") despite working fine in `npm run electron:dev`.
// `app.isPackaged` is built into Electron itself and means the same thing,
// with no extra dependency (or packaging footgun) involved.
const isDev = !app.isPackaged

let mainWindow

// The production build's dist/index.html loads its JS as
// <script type="module">, and Chromium (Electron's renderer is the same
// engine) refuses to load module scripts at all over a raw file:// origin
// — a browser security restriction, not something loadURL() options can
// override. Serving the built files through this custom "app://" scheme
// instead gives them a proper origin (registered as standard/secure below,
// same as https as far as module loading, fetch, and service worker
// registration are concerned), which is the standard fix Electron+Vite
// apps use for this. Must be called before the app is ready.
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'app',
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
  },
])

// Serves everything under dist/ through app://-/<path>. The "-" host is a
// placeholder (custom schemes need *some* host to resolve relative URLs
// against consistently) — index.html's own relative asset paths
// ("./assets/...") resolve against it correctly the same way they would
// against any real URL.
function registerAppProtocol() {
  protocol.handle('app', (request) => {
    const { pathname } = new URL(request.url)
    const relPath = decodeURIComponent(pathname === '/' || pathname === '' ? '/index.html' : pathname)
    const distRoot = path.resolve(__dirname, '../dist')
    const filePath = path.resolve(distRoot, '.' + path.sep + relPath)
    // Decoding after URL parsing can reintroduce "../" (e.g. %2e%2e%2f) —
    // never serve anything outside dist/.
    if (filePath !== distRoot && !filePath.startsWith(distRoot + path.sep)) {
      return new Response('Forbidden', { status: 403 })
    }
    return net.fetch(url.pathToFileURL(filePath).toString())
  })
}

// The .teq file path the app was launched/double-clicked with, if any (see
// package.json's build.fileAssociations). Windows/Linux pass it as a plain
// CLI argument; macOS instead fires its own 'open-file' event (registered
// below, before 'ready', since macOS can send it before the app is even
// finished starting up). Queued here and flushed once the window has
// actually finished loading — sending it any earlier would race the
// renderer's own startup and the message would just be dropped.
let pendingOpenFilePath = null

// Extensions registered as file associations below (build.fileAssociations)
// that AREN'T .teq — i.e. plain code/text files the OS can now hand to this
// app via double-click / "Open with" / "Set as default app", separately
// from Teq Vault's own .teq project format. Keep this in sync with the
// "ext" values in package.json's fileAssociations list (minus "teq").
const OPENABLE_TEXT_EXTENSIONS = new Set([
  'js', 'jsx', 'ts', 'tsx', 'html', 'css', 'scss', 'json', 'md', 'yml', 'yaml', 'xml', 'txt', 'py',
])

// In a packaged app argv[0] is the exe itself (no extra "." arg like
// `electron .` in dev), so this just looks for anything ending in a
// recognized extension rather than assuming a fixed argv index. Returns
// { filePath, isProjectFile } so the caller knows which IPC channel (and
// therefore which renderer-side loader — whole-project JSON vs. a single
// plain-text file) to use.
function extractOpenableFileFromArgv(argv) {
  for (const arg of argv) {
    const lower = arg.toLowerCase()
    if (lower.endsWith('.teq')) return { filePath: arg, isProjectFile: true }
    const ext = lower.split('.').pop()
    if (OPENABLE_TEXT_EXTENSIONS.has(ext)) return { filePath: arg, isProjectFile: false }
  }
  return null
}

function sendOpenFileWhenReady(filePath, isProjectFile) {
  if (!filePath) return
  const channel = isProjectFile ? 'menu:open-project-file' : 'menu:open-single-file'
  if (mainWindow && mainWindow.webContents && !mainWindow.webContents.isLoading()) {
    mainWindow.webContents.send(channel, filePath)
  } else {
    pendingOpenFilePath = { filePath, isProjectFile }
  }
}

// macOS: fired when a registered file is double-clicked, dropped on the
// dock icon, or "Open With" is used — including before 'ready'. Unlike the
// Windows/Linux argv path below, macOS hands this a bare path with no other
// argv noise to search through, so it's run through the same argv-scanning
// helper as a one-element array just to get the same isProjectFile check.
app.on('open-file', (event, filePath) => {
  event.preventDefault()
  const opened = extractOpenableFileFromArgv([filePath])
  if (mainWindow) {
    if (opened) sendOpenFileWhenReady(opened.filePath, opened.isProjectFile)
  } else {
    pendingOpenFilePath = opened
  }
})

// Windows/Linux: only one instance of the app should ever run. Without this
// lock, double-clicking a second .teq (or other associated) file while the
// app's already open would launch a whole separate window instead of
// opening in the existing one.
const gotSingleInstanceLock = app.requestSingleInstanceLock()
if (!gotSingleInstanceLock) {
  app.quit()
} else {
  app.on('second-instance', (event, argv) => {
    const opened = extractOpenableFileFromArgv(argv)
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.focus()
    }
    if (opened) sendOpenFileWhenReady(opened.filePath, opened.isProjectFile)
  })
}

// Electron shows no right-click menu by default, so text fields (the AI chat
// box, Settings, Notes…) and selected text had no Copy / Paste. Monaco draws
// its own editor menu, which is left alone.
function attachContextMenu(win) {
  win.webContents.on('context-menu', (_event, params) => {
    if (params.selectionText === '' && !params.isEditable && !params.linkURL) return
    const f = params.editFlags
    const items = []
    if (params.isEditable) {
      items.push({ role: 'undo', enabled: f.canUndo }, { role: 'redo', enabled: f.canRedo }, { type: 'separator' })
      items.push({ role: 'cut', enabled: f.canCut })
    }
    items.push({ role: 'copy', enabled: f.canCopy })
    if (params.isEditable) items.push({ role: 'paste', enabled: f.canPaste })
    items.push({ role: 'selectAll' })
    if (params.linkURL) {
      items.push({ type: 'separator' }, {
        label: 'Copy link address',
        click: () => require('electron').clipboard.writeText(params.linkURL),
      })
    }
    Menu.buildFromTemplate(items).popup({ window: win })
  })
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 800,
    minHeight: 600,
    // Packaged builds get their icon baked in by electron-builder itself
    // (see the "win"/"mac"/"linux" icon fields in package.json's build
    // config) via OS-level resource embedding — this line only covers the
    // *dev* window (npm run electron:dev), which otherwise shows
    // Electron's default icon since assets/ isn't part of the packaged
    // app bundle (it's not in the build "files" list, deliberately: it
    // only needs to exist at build time, not at runtime).
    ...(isDev ? { icon: path.join(__dirname, '../assets/icon.png') } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true, // preload only uses contextBridge/ipcRenderer, which sandboxed preloads allow
    },
  })

  // Never let the IDE window itself navigate away or spawn windows: anything
  // that loaded there would inherit the preload's file/terminal/git API.
  // External links open in the user's browser instead.
  const isAppUrl = (u) => u.startsWith('app://') || (isDev && u.startsWith('http://localhost:5173'))
  mainWindow.webContents.setWindowOpenHandler(({ url: target }) => {
    if (/^https?:\/\//i.test(target)) require('electron').shell.openExternal(target)
    return { action: 'deny' }
  })
  mainWindow.webContents.on('will-navigate', (event, target) => {
    if (!isAppUrl(target)) event.preventDefault()
  })

  const startUrl = isDev ? 'http://localhost:5173' : 'app://-/index.html'
  attachContextMenu(mainWindow)
  mainWindow.loadURL(startUrl)

  if (isDev) {
    mainWindow.webContents.openDevTools()
  }

  mainWindow.webContents.once('did-finish-load', () => {
    const opened = pendingOpenFilePath || extractOpenableFileFromArgv(process.argv)
    pendingOpenFilePath = null
    if (opened) {
      const channel = opened.isProjectFile ? 'menu:open-project-file' : 'menu:open-single-file'
      mainWindow.webContents.send(channel, opened.filePath)
    }
  })

  // Ask the page before closing so it can save or warn about unsaved work.
  // The page answers with app:close-now; if it never does (crashed or still
  // loading), close anyway after a few seconds so the window can't get stuck.
  let allowClose = false
  ipcMain.removeAllListeners('app:close-now')
  ipcMain.on('app:close-now', () => {
    allowClose = true
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close()
  })
  mainWindow.on('close', (e) => {
    if (allowClose || mainWindow.webContents.isLoading() || mainWindow.webContents.isCrashed()) return
    e.preventDefault()
    mainWindow.webContents.send('app:before-close')
    setTimeout(() => {
      if (mainWindow && !mainWindow.isDestroyed() && !allowClose) {
        // Only force-close if no dialog was shown (page unresponsive).
        mainWindow.webContents.executeJavaScript('!!document.querySelector("[data-close-prompt]")').then((showing) => {
          if (!showing) { allowClose = true; mainWindow.close() }
        }).catch(() => { allowClose = true; mainWindow.close() })
      }
    }, 4000)
  })

  mainWindow.on('closed', () => {
    mainWindow = null
  })
}

if (gotSingleInstanceLock) {
  app.on('ready', () => {
    registerAppProtocol() // must run after 'ready'; only once, hence not inside createWindow
    createWindow()
  })
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

app.on('activate', () => {
  if (mainWindow === null) {
    createWindow()
  }
})

// Extension -> MIME map for binary reads (fs:read below) — used to build a
// proper data URL so images render correctly via <img src="..."> (see
// Editor.jsx's BinaryFileView / Preview.jsx) and DocPreview.jsx's mammoth
// conversion gets a real docx MIME rather than a generic fallback. Not
// exhaustive — anything not listed just falls back to
// application/octet-stream, which is harmless for files the app never
// renders inline (only images and docx/xlsx/pptx currently need the real
// type).
const MIME_TYPES = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  svg: 'image/svg+xml',
  avif: 'image/avif',
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
}

// File system IPC handlers
//
// `binary` (added alongside the File-menu "Open Folder" native-fs flow —
// see App.jsx's handleOpenFolderNative) switches between reading/writing
// plain UTF-8 text and reading/writing a base64 data URL. Without this,
// loading an image through this path read its raw bytes as if they were
// UTF-8 text (silently corrupting it), and writing one back would write the
// literal string "data:image/png;base64,...." to disk instead of decoding
// it back to real image bytes.
ipcMain.handle('fs:read', async (event, filePath, binary) => {
  try {
    if (binary) {
      const buf = await fs.promises.readFile(filePath)
      const ext = path.extname(filePath).slice(1).toLowerCase()
      const mime = MIME_TYPES[ext] || 'application/octet-stream'
      return `data:${mime};base64,${buf.toString('base64')}`
    }
    return await fs.promises.readFile(filePath, 'utf-8')
  } catch (err) {
    throw new Error(`Failed to read file: ${err.message}`)
  }
})

ipcMain.handle('fs:write', async (event, filePath, content, binary) => {
  try {
    const dir = path.dirname(filePath)
    await fs.promises.mkdir(dir, { recursive: true })
    if (binary) {
      const base64 = (content || '').split(',')[1] || ''
      await fs.promises.writeFile(filePath, Buffer.from(base64, 'base64'))
    } else {
      await fs.promises.writeFile(filePath, content, 'utf-8')
    }
  } catch (err) {
    throw new Error(`Failed to write file: ${err.message}`)
  }
})

ipcMain.handle('fs:delete', async (event, filePath) => {
  try {
    await fs.promises.unlink(filePath)
  } catch (err) {
    throw new Error(`Failed to delete file: ${err.message}`)
  }
})

// The AI panel's "Failed to fetch" comes from calling an AI API directly
// from the renderer: that's a browser context, and most of these APIs
// don't send CORS headers permitting cross-origin fetches from a webpage,
// so the browser blocks the request before it ever leaves the machine (this
// shows up as a generic "Failed to fetch", not a 4xx/5xx). The main process
// isn't a browser — it's plain Node — so it isn't subject to CORS at all.
// Proxying the call through IPC (renderer -> main -> provider -> main ->
// renderer) is the standard fix for any Electron app that talks to an API
// with no CORS allowance. See src/aiProviders.js for the renderer side of
// this (provider metadata, and the one exception — Gemini — that's allowed
// to skip this proxy and call straight from the browser in the web/PWA
// build, since Google's API explicitly permits it).
//
// Each provider speaks a different request/response shape (Anthropic's own
// Messages API; Gemini's contents/parts shape; Groq and OpenRouter both
// speak the OpenAI-compatible chat-completions shape) — normalized here to
// a single `{ text }` so AiChat.jsx doesn't need to know which provider it
// asked.

// `systemPrompt` carries the file-edit protocol instructions (see
// src/aiProviders.js's buildSystemPrompt) — each API takes it in a
// different place, hence a separate param instead of just another message.
// max_tokens is bumped well past the old 1024 default since a response can
// now legitimately contain one or more whole file bodies, not just a short
// chat reply.

// `model` is whatever the renderer resolved via src/aiProviders.js's
// getSelectedModel() (the user's per-provider pick, falling back to that
// provider's defaultModel) — falling back again here to a hardcoded model
// is just a last-resort safety net in case an older renderer build ever
// calls this without passing one.
// Every AI provider call below goes through this — without it, a request
// that never gets a response (dead connection, provider-side hang, etc.)
// leaves the renderer's "AI is thinking" state stuck forever with no way
// out except a full app reload. Was 90s — too aggressive in practice: some
// providers' free/preview tiers (NVIDIA NIM in particular) can legitimately
// take longer than that on a large request, so 90s was killing genuinely
// in-progress responses, not just actually-hung ones. 5 minutes is still a
// real ceiling (never hangs forever), just one long enough that a slow-but-
// working response doesn't get cut off. The Stop button in AiChat.jsx is
// still there for anyone who doesn't want to wait that long. Throws a
// clearly-labeled timeout error so it doesn't look like a generic network
// failure.
const AI_REQUEST_TIMEOUT_MS = 300000

async function fetchWithTimeout(url, options, timeoutMs = AI_REQUEST_TIMEOUT_MS) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await fetch(url, { ...options, signal: controller.signal })
  } catch (err) {
    if (err.name === 'AbortError') {
      throw new Error(`Request timed out after ${Math.round(timeoutMs / 1000)}s — the AI provider didn't respond in time.`)
    }
    throw err
  } finally {
    clearTimeout(timer)
  }
}

// Reads a provider response and throws a useful error on non-2xx. Before
// this, a body-less error (e.g. HTTP 410 from a retired model) surfaced as
// just the bare status text ("API error: Gone"), with no status code and
// no hint what to do. Now includes the HTTP status, whatever message the
// provider sent, and a hint for the two common causes.
async function parseProviderResponse(response) {
  const raw = await response.text().catch(() => '')
  let data = null
  try { data = JSON.parse(raw) } catch { /* non-JSON body */ }
  if (!response.ok) {
    const msg =
      (typeof data?.error === 'string' ? data.error : data?.error?.message) ||
      data?.message || data?.detail || raw.slice(0, 300) || response.statusText
    let hint = ''
    if (response.status === 404 || response.status === 410) {
      hint = ' — the selected model was probably retired or renamed. Pick a different model in Settings.'
    } else if (/degraded|cannot be invoked/i.test(String(msg))) {
      hint = ' — that model is down on the provider\'s side right now. Pick another model (the app also tries the others automatically).'
    } else if (response.status === 401 || response.status === 403) {
      hint = ' — check the API key (and billing, for providers that require it).'
    } else if (response.status === 429) {
      hint = ' — rate limit or quota reached. Wait a bit or switch provider/model.'
    }
    throw new Error(`HTTP ${response.status}: ${msg}${hint}`)
  }
  return data
}

async function callAnthropic(apiKey, messages, systemPrompt, model) {
  const response = await fetchWithTimeout('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model: model || 'claude-sonnet-5',
      max_tokens: 8192,
      ...(systemPrompt ? { system: systemPrompt } : {}),
      messages,
    }),
  })
  const data = await parseProviderResponse(response)
  return data.content[0].text
}

async function callGemini(apiKey, messages, systemPrompt, model) {
  // Gemini uses "contents"/"parts" instead of "messages"/"content", and
  // "model" instead of "assistant" as the non-user role.
  const contents = messages.map((m) => ({
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: m.content }],
  }))
  const body = { contents }
  if (systemPrompt) body.systemInstruction = { parts: [{ text: systemPrompt }] }
  const response = await fetchWithTimeout(
    `https://generativelanguage.googleapis.com/v1beta/models/${model || 'gemini-3.6-flash'}:generateContent`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify(body),
    }
  )
  const data = await parseProviderResponse(response)
  return data.candidates?.[0]?.content?.parts?.[0]?.text || '(empty response)'
}

async function callOpenAICompatible(baseUrl, model, apiKey, messages, systemPrompt) {
  const fullMessages = systemPrompt ? [{ role: 'system', content: systemPrompt }, ...messages] : messages
  const response = await fetchWithTimeout(baseUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ model, messages: fullMessages }),
  })
  const data = await parseProviderResponse(response)
  return data.choices?.[0]?.message?.content || '(empty response)'
}

ipcMain.handle('ai:send-message', async (event, { provider, apiKey, messages, systemPrompt, model }) => {
  try {
    switch (provider) {
      case 'gemini':
        return { text: await callGemini(apiKey, messages, systemPrompt, model) }
      case 'groq':
        return {
          text: await callOpenAICompatible(
            'https://api.groq.com/openai/v1/chat/completions',
            model || 'llama-3.3-70b-versatile',
            apiKey,
            messages,
            systemPrompt
          ),
        }
      case 'openrouter':
        return {
          text: await callOpenAICompatible(
            'https://openrouter.ai/api/v1/chat/completions',
            model || 'nvidia/nemotron-3-ultra-550b-a55b:free',
            apiKey,
            messages,
            systemPrompt
          ),
        }
      case 'openai':
        return {
          text: await callOpenAICompatible(
            'https://api.openai.com/v1/chat/completions',
            model || 'gpt-5.6-terra',
            apiKey,
            messages,
            systemPrompt
          ),
        }
      case 'nvidianim':
        return {
          text: await callOpenAICompatible(
            'https://integrate.api.nvidia.com/v1/chat/completions',
            model || 'z-ai/glm-5.3-flash',
            apiKey,
            messages,
            systemPrompt
          ),
        }
      case 'mistral':
        return {
          text: await callOpenAICompatible(
            'https://api.mistral.ai/v1/chat/completions',
            model || 'mistral-small-2603',
            apiKey,
            messages,
            systemPrompt
          ),
        }
      case 'cerebras':
        return {
          text: await callOpenAICompatible(
            'https://api.cerebras.ai/v1/chat/completions',
            model || 'gpt-oss-120b',
            apiKey,
            messages,
            systemPrompt
          ),
        }
      case 'anthropic':
      default:
        return { text: await callAnthropic(apiKey, messages, systemPrompt, model) }
    }
  } catch (err) {
    throw new Error(`API error: ${err.message}`)
  }
})

// Mirrors importFolder.js's IGNORE_DIR_NAMES (the browser-side "Open
// Folder" importer already skips these) — fs:list below is the *native*
// desktop equivalent and was missing this entirely, only skipping
// dot-directories. That gap meant opening any real JS project folder (this
// one included — it has its own node_modules) walked into node_modules and
// fs.promises.stat()'d every single file in it, one at a time, fully
// serially. For a typical node_modules (tens of thousands of files) that's
// enough to make the whole app look completely frozen for a long stretch —
// this was very likely the actual cause of the freezing/unresponsiveness.
const NATIVE_IGNORE_DIR_NAMES = new Set([
  'node_modules', '.git', '.svn', '.hg', 'dist', 'build', 'out',
  '.next', '.nuxt', '.cache', '.parcel-cache', '.turbo', 'coverage',
  '.vscode', '.idea', '__pycache__',
])

ipcMain.handle('fs:list', async (event, dirPath) => {
  try {
    const files = []
    const walk = async (dir) => {
      const entries = await fs.promises.readdir(dir, { withFileTypes: true })
      for (const entry of entries) {
        const fullPath = path.join(dir, entry.name)
        if (entry.isFile()) {
          // `size` lets the renderer apply the same import size limits used
          // everywhere else (see importFolder.js's MAX_FILE_SIZE /
          // MAX_BINARY_FILE_SIZE) without a second round-trip per file.
          const stat = await fs.promises.stat(fullPath)
          files.push({
            path: fullPath,
            name: entry.name,
            size: stat.size,
          })
        } else if (
          entry.isDirectory() &&
          !entry.name.startsWith('.') &&
          !NATIVE_IGNORE_DIR_NAMES.has(entry.name)
        ) {
          await walk(fullPath)
        }
      }
    }
    await walk(dirPath)
    return files
  } catch (err) {
    throw new Error(`Failed to list files: ${err.message}`)
  }
})

ipcMain.handle('dialog:open-directory', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openDirectory'],
  })
  return result.filePaths[0] || null
})

ipcMain.handle('dialog:open-file', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openFile'],
  })
  return result.filePaths[0] || null
})

ipcMain.handle('dialog:open-files', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openFile', 'multiSelections'],
  })
  return result.canceled ? [] : result.filePaths
})

// Folder picker that lets the user create a new folder (macOS shows a
// "New Folder" button with createDirectory; Windows' picker has its own).
ipcMain.handle('dialog:choose-project-folder', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Choose or create the folder for this project',
    buttonLabel: 'Use this folder',
    properties: ['openDirectory', 'createDirectory'],
  })
  return result.canceled ? null : result.filePaths[0] || null
})

ipcMain.handle('dialog:save-file', async (event, defaultPath, filters) => {
  const result = await dialog.showSaveDialog(mainWindow, {
    defaultPath,
    filters,
  })
  return result.filePath || null
})

// ── Terminal ──────────────────────────────────────────────────────────────
// A plain child_process.spawn per command, not a real pty (node-pty was
// deliberately avoided — it's a native module that needs rebuilding against
// Electron's exact ABI, which is exactly the kind of packaging landmine that
// caused the earlier electron-is-dev/EPERM build failures on this project).
// The tradeoff: no ANSI cursor control, no truly interactive programs
// (vim, a REPL that needs a real tty) — but npm/git/node/build commands,
// which is what an IDE's terminal panel is for, work fine streamed this way.
//
// Only one command runs at a time (see `runningProc` below) — Terminal.jsx
// disables its input while a command is in flight, matching that.
let runningProc = null

ipcMain.handle('terminal:run', async (event, { command, cwd }) => {
  return new Promise((resolve) => {
    if (runningProc) {
      resolve({ code: 1, error: 'A command is already running' })
      return
    }
    const workDir = cwd || os.homedir()
    const isWin = process.platform === 'win32'
    const shell = isWin ? 'cmd.exe' : process.env.SHELL || '/bin/bash'
    const args = isWin ? ['/d', '/s', '/c', command] : ['-c', command]

    let child
    try {
      // windowsVerbatimArguments: without this, Node re-escapes every quote
      // character INSIDE `command` before handing the whole thing to
      // cmd.exe as a single argument (since from Node's point of view,
      // `command` is just one array element that happens to contain quote
      // characters, and it doesn't know those quotes are meant for cmd.exe
      // to parse, not to survive as literal text). cmd.exe then re-parses
      // that already-escaped string itself, so a command like
      // `python "file.py"` turns into cmd.exe seeing `python \"file.py\"`
      // — and when THAT reaches python.exe, standard Windows argv parsing
      // treats `\"` as an escaped, literal quote character rather than a
      // delimiter, so python receives the filename as the 7 literal
      // characters `"file.py"`, quote marks included, and fails to open
      // it. This affects any command with quoted arguments on Windows —
      // not just the Run button, but e.g. `git commit -m "message"` too.
      // windowsVerbatimArguments tells Node to skip its own escaping and
      // hand `command` to cmd.exe exactly as written, so cmd.exe's own
      // (single) round of quote parsing is the only one that happens.
      child = spawn(shell, args, { cwd: workDir, windowsHide: true, windowsVerbatimArguments: isWin })
    } catch (err) {
      resolve({ code: 1, error: err.message })
      return
    }
    runningProc = child

    child.stdout.on('data', (chunk) => {
      if (!event.sender.isDestroyed()) event.sender.send('terminal:data', chunk.toString())
    })
    child.stderr.on('data', (chunk) => {
      if (!event.sender.isDestroyed()) event.sender.send('terminal:data', chunk.toString())
    })
    // Only clear runningProc if it's still THIS child — after a kill the old
    // process's late 'close' event used to null out a newer command's slot,
    // letting two commands run at once.
    child.on('error', (err) => {
      if (runningProc === child) runningProc = null
      resolve({ code: 1, error: err.message })
    })
    child.on('close', (code) => {
      if (runningProc === child) runningProc = null
      resolve({ code })
    })
  })
})

ipcMain.handle('terminal:kill', async () => {
  if (!runningProc) return false
  const child = runningProc
  if (process.platform === 'win32' && child.pid) {
    // child.kill() on Windows only ends cmd.exe, leaving whatever it started
    // (npm run dev, node servers…) running. taskkill /T ends the whole tree.
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true })
  } else {
    child.kill()
  }
  // runningProc is cleared by the child's own 'close' handler.
  return true
})

ipcMain.handle('terminal:home-dir', async () => os.homedir())

// Backs the "Run" button on .py files (see Toolbar.jsx/App.jsx's
// handleRunPython and Terminal.jsx's runRequest handling) — a fresh,
// unique scratch directory to write the file's CURRENT editor content
// into before running it, since that content may not exist as a real
// file on disk at all (an unlinked "New Project" file lives only in
// memory/IndexedDB — see fs.js). A new mkdtemp() call per run means two
// files with the same name (e.g. running the same script twice, or two
// different projects both having a script.py) never collide.
ipcMain.handle('fs:get-temp-dir', async () => fs.promises.mkdtemp(path.join(os.tmpdir(), 'teqvault-run-')))

// ── Python REPL (desktop console — see PythonConsole.jsx) ──────────────────
// Deliberately separate from terminal:run's runningProc above: that's a
// one-shot "run to completion" model (spawn, wait, resolve), which can't
// hold a REPL's state (variables defined by one line need to still exist
// for the next). This instead keeps ONE `python -u -i` (unbuffered,
// interactive) child process alive for as long as the Console panel is
// open, and streams its stdin/stdout as a plain pipe. That's genuinely
// enough for a REPL — Python's own -i mode doesn't need a real pty to
// work, it just needs something writing lines to its stdin — unlike
// terminal:run, this was never a candidate for node-pty (see that
// function's comment on why it's avoided in this project) since a single
// long-lived pipe is far simpler than trying to fake a full terminal.
let replProc = null

ipcMain.handle('python-repl:start', async (event) => {
  if (replProc) {
    replProc.kill()
    replProc = null
  }
  return new Promise((resolve) => {
    let child
    try {
      // `-u`: unbuffered — without this, Python buffers stdout when it's
      // not attached to a real terminal (exactly this case), so output
      // wouldn't stream, it'd all arrive in one burst whenever the buffer
      // happened to flush. `-i`: interactive — keeps reading from stdin
      // and printing `>>>`/`...` prompts + expression results, same as
      // running `python` with no arguments at a real terminal.
      child = spawn('python', ['-u', '-i'], { windowsHide: true })
    } catch (err) {
      resolve({ error: err.message })
      return
    }
    replProc = child
    child.stdout.on('data', (chunk) => {
      if (!event.sender.isDestroyed()) event.sender.send('python-repl:data', chunk.toString())
    })
    child.stderr.on('data', (chunk) => {
      if (!event.sender.isDestroyed()) event.sender.send('python-repl:data', chunk.toString())
    })
    child.on('error', (err) => {
      replProc = null
      if (!event.sender.isDestroyed()) event.sender.send('python-repl:exit', err.message)
    })
    child.on('close', () => {
      replProc = null
      if (!event.sender.isDestroyed()) event.sender.send('python-repl:exit', null)
    })
    resolve({ ok: true })
  })
})

ipcMain.handle('python-repl:send', async (event, line) => {
  if (!replProc) return { error: 'No Python session running' }
  replProc.stdin.write(line + '\n')
  return { ok: true }
})

ipcMain.handle('python-repl:stop', async () => {
  if (!replProc) return false
  replProc.kill()
  replProc = null
  return true
})

// ── "Run" for scripts (output shown in the Preview pane) ──
// One-shot "run this file to completion": output streams back as it happens
// and stdin stays open so input()/readline prompts can be answered from the
// Preview pane. Python (PythonOutput.jsx) and JavaScript via Node
// (JsOutput.jsx) share this code; each registers its own channels
// (`python-run:*`, `js-run:*`) and keeps its own running process.
//
// Deliberately separate from terminal:run — that one feeds the Terminal
// panel's own listener, and this must never fight it for 'terminal:data'.
function killTree(child) {
  if (!child || !child.pid) return
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true })
  } else {
    try { child.kill() } catch { /* already gone */ }
  }
}

function registerScriptRunner(channel, spec) {
  let proc = null

  ipcMain.handle(`${channel}:start`, async (event, { filePath, cwd }) => {
    if (typeof filePath !== 'string' || !spec.extensions.some((ext) => filePath.toLowerCase().endsWith(ext))) {
      return { code: 1, error: `Only ${spec.extensions.join(' / ')} files can be run here.` }
    }
    if (!fs.existsSync(filePath)) return { code: 1, error: `File not found: ${filePath}` }
    if (proc) {
      killTree(proc)
      proc = null
    }
    const send = (chunk) => {
      if (!event.sender.isDestroyed()) event.sender.send(`${channel}:data`, chunk)
    }

    for (let i = 0; i < spec.candidates.length; i++) {
      const [cmd, ...pre] = spec.candidates[i]
      const isLast = i === spec.candidates.length - 1
      const result = await new Promise((resolve) => {
        let child
        let produced = false
        try {
          child = spawn(cmd, [...pre, ...(typeof spec.args === 'function' ? spec.args() : spec.args), filePath], {
            cwd: cwd || path.dirname(filePath),
            env: { ...process.env, ...spec.env },
            windowsHide: true,
          })
        } catch (err) {
          resolve({ launchFailed: true, error: err.message })
          return
        }
        proc = child
        child.stdout.on('data', (c) => { produced = true; send(c.toString()) })
        child.stderr.on('data', (c) => { produced = true; send(c.toString()) })
        child.on('error', (err) => {
          if (proc === child) proc = null
          resolve({ launchFailed: err.code === 'ENOENT', error: err.message })
        })
        child.on('close', (code) => {
          if (proc === child) proc = null
          // 9009 = Windows "command not found" (incl. the Python Store stub).
          resolve({ code, launchFailed: process.platform === 'win32' && code === 9009 && !produced })
        })
      })
      if (result.launchFailed && !isLast) continue
      if (result.launchFailed) return { code: 1, error: spec.notFoundMessage }
      return result.error ? { code: 1, error: result.error } : { code: result.code }
    }
    return { code: 1, error: spec.notFoundMessage }
  })

  ipcMain.handle(`${channel}:send`, async (event, text) => {
    if (!proc || !proc.stdin || proc.stdin.destroyed) return false
    proc.stdin.write(String(text) + '\n')
    return true
  })

  ipcMain.handle(`${channel}:stop`, async () => {
    if (!proc) return false
    killTree(proc)
    return true
  })
}

// Interpreter: `python` first; on Windows `python` is often only the
// Microsoft Store stub, so the `py -3` launcher is tried next. Elsewhere
// `python3` is tried before `python`.
registerScriptRunner('python-run', {
  extensions: ['.py'],
  candidates: process.platform === 'win32' ? [['python'], ['py', '-3']] : [['python3'], ['python']],
  args: ['-u'],
  env: { PYTHONIOENCODING: 'utf-8', PYTHONDONTWRITEBYTECODE: '1', PYTHONUNBUFFERED: '1' },
  notFoundMessage:
    "Couldn't start Python. Install it from python.org (tick \"Add python.exe to PATH\") and make sure `python --version` works in a terminal.",
})

// Node keeps a piped, still-open stdin alive after readline closes, so a
// finished script would never exit. This tiny preload unrefs stdin whenever
// it is paused. (Written to the temp folder because an external `node`
// can't read files inside the packaged app's asar archive.)
function nodeStdinPreload() {
  const file = path.join(require('os').tmpdir(), 'teqvault-node-preload.cjs')
  try {
    fs.writeFileSync(
      file,
      "try{const s=process.stdin;s.on('pause',()=>{if(s.isPaused()&&s._handle&&s._handle.unref)s._handle.unref()});s.on('resume',()=>{if(s._handle&&s._handle.ref)s._handle.ref()})}catch(_){}\n"
    )
    return ['-r', file]
  } catch {
    return []
  }
}

registerScriptRunner('js-run', {
  extensions: ['.js', '.mjs', '.cjs'],
  candidates: [['node']],
  args: nodeStdinPreload,
  env: {},
  notFoundMessage:
    "Couldn't start Node.js. Install it from nodejs.org and make sure `node --version` works in a terminal.",
})

// Resolves a `cd` target against the current cwd and confirms it's actually
// a directory — handled here rather than by just spawning `cd` as a command,
// since `cd` only changes the *spawned subprocess's* directory, not anything
// that persists to the next command (each terminal:run call is a fresh
// process). Terminal.jsx special-cases `cd` client-side to call this instead
// of running it as a real command — see its handleCommand.
ipcMain.handle('terminal:resolve-cwd', async (event, { cwd, target }) => {
  const base = cwd || os.homedir()
  const resolved = target.startsWith('~')
    ? path.join(os.homedir(), target.slice(1))
    : path.resolve(base, target)
  const stat = await fs.promises.stat(resolved)
  if (!stat.isDirectory()) throw new Error(`Not a directory: ${resolved}`)
  return resolved
})

// ── Git ───────────────────────────────────────────────────────────────────
// Thin wrapper around simple-git (already a listed dependency, previously
// unused). Every handler takes an explicit repoPath rather than assuming a
// single global cwd — see src/store.js's desktopFolderPath, set from
// GitPanel.jsx / Terminal.jsx via dialog:open-directory.
function gitAt(repoPath) {
  if (!repoPath) throw new Error('No folder selected')
  return simpleGit(repoPath)
}

ipcMain.handle('git:status', async (event, repoPath) => {
  try {
    return await gitAt(repoPath).status()
  } catch (err) {
    throw new Error(err.message)
  }
})

ipcMain.handle('git:log', async (event, { repoPath, limit }) => {
  try {
    const log = await gitAt(repoPath).log({ maxCount: limit || 30 })
    return log.all
  } catch (err) {
    throw new Error(err.message)
  }
})

ipcMain.handle('git:diff', async (event, { repoPath, file, staged }) => {
  try {
    const args = staged ? ['--cached'] : []
    if (file) args.push('--', file)
    return await gitAt(repoPath).diff(args)
  } catch (err) {
    throw new Error(err.message)
  }
})

ipcMain.handle('git:stage', async (event, { repoPath, files }) => {
  try {
    await gitAt(repoPath).add(files)
    return true
  } catch (err) {
    throw new Error(err.message)
  }
})

ipcMain.handle('git:unstage', async (event, { repoPath, files }) => {
  try {
    await gitAt(repoPath).reset(['--', ...files])
    return true
  } catch (err) {
    throw new Error(err.message)
  }
})

ipcMain.handle('git:commit', async (event, { repoPath, message }) => {
  try {
    return await gitAt(repoPath).commit(message)
  } catch (err) {
    throw new Error(err.message)
  }
})

ipcMain.handle('git:branches', async (event, repoPath) => {
  try {
    return await gitAt(repoPath).branchLocal()
  } catch (err) {
    throw new Error(err.message)
  }
})

ipcMain.handle('git:checkout', async (event, { repoPath, branch }) => {
  try {
    await gitAt(repoPath).checkout(branch)
    return true
  } catch (err) {
    throw new Error(err.message)
  }
})

ipcMain.handle('git:create-branch', async (event, { repoPath, branch }) => {
  try {
    await gitAt(repoPath).checkoutLocalBranch(branch)
    return true
  } catch (err) {
    throw new Error(err.message)
  }
})

ipcMain.handle('git:init', async (event, repoPath) => {
  try {
    await gitAt(repoPath).init()
    return true
  } catch (err) {
    throw new Error(err.message)
  }
})

ipcMain.handle('git:push', async (event, repoPath) => {
  try {
    return await gitAt(repoPath).push()
  } catch (err) {
    throw new Error(err.message)
  }
})

ipcMain.handle('git:pull', async (event, repoPath) => {
  try {
    return await gitAt(repoPath).pull()
  } catch (err) {
    throw new Error(err.message)
  }
})

// Menu
const template = [
  {
    label: 'File',
    submenu: [
      {
        label: 'Open File…',
        accelerator: 'CmdOrCtrl+O',
        click: () => {
          mainWindow?.webContents.send('menu:open-file')
        },
      },
      {
        label: 'Open Folder…',
        accelerator: 'CmdOrCtrl+Shift+O',
        click: () => {
          mainWindow?.webContents.send('menu:open-folder')
        },
      },
      {
        label: 'Save As…',
        accelerator: 'CmdOrCtrl+Shift+S',
        click: () => {
          mainWindow?.webContents.send('menu:save-as')
        },
      },
      { type: 'separator' },
      {
        label: 'Exit',
        accelerator: 'CmdOrCtrl+Q',
        click: () => {
          app.quit()
        },
      },
    ],
  },
  {
    label: 'Edit',
    submenu: [
      { role: 'undo' },
      { role: 'redo' },
      { type: 'separator' },
      { role: 'cut' },
      { role: 'copy' },
      { role: 'paste' },
    ],
  },
  {
    label: 'View',
    submenu: [
      { role: 'reload' },
      { role: 'forceReload' },
      { role: 'toggleDevTools' },
    ],
  },
  {
    label: 'Help',
    submenu: [
      {
        label: 'Keyboard Shortcuts',
        accelerator: 'CmdOrCtrl+Shift+/',
        click: () => {
          mainWindow?.webContents.send('menu:show-shortcuts')
        },
      },
      {
        label: 'Support on Ko-fi',
        click: () => require('electron').shell.openExternal('https://ko-fi.com/teqvault'),
      },
      {
        label: 'Getting Started',
        click: () => {
          mainWindow?.webContents.send('menu:show-getting-started')
        },
      },
      // A "Check for Updates" item is a natural neighbor here once there's
      // an actual update-check mechanism (e.g. electron-updater against
      // GitHub Releases) wired up — nothing to hook it to yet, so it's left
      // out rather than added as a dead stub.
    ],
  },
]

const menu = Menu.buildFromTemplate(template)
Menu.setApplicationMenu(menu)
