# Smart Money Matrix Terminal — GitHub Pages Build

This version is only:

- `index.html`
- `styles.css`
- `app.js`

## How to host on GitHub Pages

1. Create a new GitHub repository.
2. Upload these files to the root of the repo.
3. Go to **Settings → Pages**.
4. Set **Source** to `Deploy from a branch`.
5. Pick the `main` branch and `/root` folder.
6. Open the Pages URL GitHub gives you.

## Important note

This static version fetches directly from `https://data-api.polymarket.com` in the browser. If Polymarket blocks browser CORS, the UI will load but the feed will show a fetch error.

If that happens, host the old `server.js` on Render, Railway, or Vercel, then change the fetch layer in `app.js` to call your hosted backend instead of direct Polymarket requests.
