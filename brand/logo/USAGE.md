# StayOS logo: concepts and usage

Open `index.html` in this folder to see every version side by side, on light and dark backgrounds and at 16 to 96 px.

## The three concepts

| Concept | Idea | Best for |
|---|---|---|
| **A · Doorway** (`concept-a-doorway/`) | Today's door-and-keyhole, refined: an arched doorway standing on a threshold, with the keyhole as the one detail. A stay starts at a door you can lock. | Keeping continuity with the app as it is now. |
| **B · Two doors** (`concept-b-two-doors/`) | An arched doorway and its reflection in the backwater join into the S of StayOS. One line, one weight. | A lettermark that reads as "S" at any size. |
| **C · Roof and ledger** (`concept-c-roof-ledger/`) | A roof over three ledger rows: the hostel under one roof, its books in order. | Saying what the product does at a glance. |

All three use the same wordmark: **Geist Semibold at −2% tracking**, the face the app already uses, turned into outlines so it looks the same everywhere without the font installed.

## Files

Each concept folder has four layouts in four colour versions:

| Layout | File | Use it for |
|---|---|---|
| Horizontal | `horizontal-*.svg` | Website header, emails, invoices, documents |
| Stacked | `stacked-*.svg` | Social profiles, splash screens, print covers |
| App icon | `app-icon-*.svg` | Favicon, home-screen icon, profile pictures |
| Icon only | `icon-*.svg` | Watermarks, tight spaces, next to the wordmark already set |

| Version | File suffix | Background |
|---|---|---|
| Full colour | `-color` | White or the light canvas (#F7F7F5) |
| Reversed | `-reversed` | Dark (#0E0E0D, #161615) or photos with a dark area |
| One colour, dark | `-mono-dark` | Light backgrounds where only one ink is possible (fax, stamps, engraving) |
| One colour, light | `-mono-light` | Dark backgrounds where only white is possible |

`wordmark/` has the word StayOS alone in the same four versions.

In the one-colour versions the symbol is cut out of the tile, so the background shows through: they work on any plain background.

## Colours

| Role | Value |
|---|---|
| Brand teal (tile, light backgrounds) | `#0C7366` |
| Brand teal (tile, dark backgrounds) | `#0F8070` |
| Light teal (symbol alone on dark) | `#4FC2AE` |
| Ink (wordmark on light) | `#191917` |
| White (symbol on the tile, wordmark on dark) | `#FFFFFF` |

White on brand teal is 5.7:1, and ink on white is 17.6:1, both above the 4.5:1 that small text needs.

## Clear space and size

- Keep clear space around the logo equal to **half the height of the tile** on every side. Nothing else goes inside it.
- Smallest sizes: the horizontal logo at **96 px wide** on screen (25 mm in print); the app icon at **16 px** (favicon), where it was checked.

## Don't

- Don't stretch, squash, rotate or skew it.
- Don't recolour it outside the colours above, or add gradients, shadows, glows or outlines.
- Don't retype the wordmark in another font, or change the spacing between the tile and the word.
- Don't put it on a busy photo without a plain area behind it.

## Using it on the web

```html
<img src="/brand/stayos-horizontal-color.svg" alt="StayOS" height="32">
```

Every file carries a `<title>` and `<desc>` for screen readers. Size it by height and let the width follow.

## PNG copies

For a PNG (for example a 1024 px app-store icon), open the SVG in a browser or a design tool and export it, or use Inkscape:

```bash
inkscape app-icon-color.svg --export-type=png --export-width=1024
```

iPhone app icons need a square image with no rounded corners and no transparency, because iOS rounds the corners itself. Export the tile without its corner radius for that one use.
