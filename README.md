# <img src="img/icon128.png" width="32" height="32" alt=""> Bookmarq

Bookmarq brings your bookmarks to Chrome's new tab page.

[![Available in the Chrome Web Store](https://developer.chrome.com/static/docs/webstore/branding/image/UV4C4ybeBTsZt43U4xis.png)](https://chromewebstore.google.com/detail/bookmarq/jkkbbfkflmfkfilalhlblmdnlgllmfai)

- Light and dark themes with customizable colors.
- Folder and subfolder navigation.
- Bookmark search.
- Open all web links in a folder, optionally in a tab group (excluding subfolders).
- Create, edit and delete bookmarks and folders. Undo and redo changes.
- Drag and drop bookmarks and folders. Pin cards to the top.
- Support for right-to-left languages.

To edit or move items, turn on **Bookmark editing** in **Settings**.

Runs locally in Chrome without ads, analytics or external services.

Requires Google Chrome 154 or later.

## Manual installation

1. Download this repository as a ZIP and extract it.
2. Open `chrome://extensions`.
3. Enable **Developer mode**.
4. Click **Load unpacked** and select the folder containing `manifest.json`.

No build step is required. Chrome loads the extension directly from the extracted folder, so choose a permanent location for it.

## Permissions

**`bookmarks`** - Read, display, search and organize your bookmarks.  
**`favicon`** - Display website icons provided by Chrome.  
**`tabGroups`** - Name newly created tab groups after their bookmark folders.  
**`storage`** - Save settings and pinned cards locally and keep a temporary history of bookmark edits.

## Privacy

Read the [privacy policy](PRIVACY.md) for details about bookmark access, in-memory data and saved settings.
