# <img src="img/icon128.png" width="32" height="32" alt=""> Bookmarq

Bookmarq brings your bookmarks to Chrome's new tab page.

[![Available in the Chrome Web Store](https://developer.chrome.com/static/docs/webstore/branding/image/UV4C4ybeBTsZt43U4xis.png)](https://chromewebstore.google.com/detail/bookmarq/jkkbbfkflmfkfilalhlblmdnlgllmfai)

- Light and dark themes.
- Folder and subfolder navigation.
- Bookmark search.
- Open all web links in a folder, optionally in a tab group (excluding links in subfolders).
- Drag and drop cards and pin them to the top.
- Support for Chrome's Split View.

Runs locally in Chrome without ads, analytics or external services.

Requires Google Chrome 134 or later (155 or later for Split View support).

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

## Privacy

Read the [privacy policy](PRIVACY.md) for details about bookmark access, in-memory data and saved settings.
