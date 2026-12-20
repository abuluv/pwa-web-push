# manifest.webmanifest

The web app manifest. Serve it as `/manifest.webmanifest`, link it from every page, and replace the names, colors and the icon URL placeholders.

```json
{
  "name": "APP NAME",
  "short_name": "APP",
  "start_url": "/",
  "scope": "/",
  "display": "standalone",
  "background_color": "#ffffff",
  "theme_color": "#ffffff",
  "icons": [
    { "src": "ICON_192_URL", "sizes": "192x192", "type": "image/png", "purpose": "any" },
    { "src": "ICON_512_URL", "sizes": "512x512", "type": "image/png", "purpose": "any" },
    { "src": "MASKABLE_ICON_512_URL", "sizes": "512x512", "type": "image/png", "purpose": "maskable" }
  ]
}
```
