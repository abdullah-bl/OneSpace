# OneSpace landing page («مساحة»)

A static marketing page in two languages. Plain HTML and CSS, one small script, no build step,
and no requests outside this folder: fonts are bundled, nothing comes from a CDN.

| File | What |
|---|---|
| `index.html` | Arabic (`lang="ar" dir="rtl"`) |
| `en/index.html` | English (`ltr`) |
| `styles.css` | one stylesheet for both directions (logical properties only) |
| `contact.js` | turns the contact form into an email in the visitor's own mail program |
| `fonts/` | IBM Plex Sans Arabic 400/500/700 and Readex Pro 600 (Arabic and Latin subsets), SIL Open Font License; licences beside them |
| `diagram.py` | writes the "where OneSpace sits" SVG into both pages; not needed to serve the site (see below) |

## The diagram

The systems diagram is inline SVG, a wide drawing and a narrow one for phones, written into both
pages between `<!-- diagram:start -->` and `<!-- diagram:end -->`. To change a label or the layout,
edit `diagram.py` and run `python3 diagram.py`; don't edit the SVG in the pages by hand. Its colours
come from `styles.css` (`.dg-*`).

## View it

Open `index.html` in a browser, or serve the folder:

```sh
cd site
python3 -m http.server 8080      # or: bunx serve .
```

Then open `localhost:8080` (Arabic) or `localhost:8080/en/` (English).

## Deploy

Copy the whole `site/` folder to any static host or web server (nginx, Apache, an internal file
server, object storage with static hosting). Keep the folder layout: the pages link to each other
and to `styles.css`, `contact.js` and `fonts/` by relative paths, so it also works from a sub-path.
`diagram.py` and this README can be left out.

## Before publishing

- **Contact address.** The form has no backend. It opens the visitor's email program with a
  message to a placeholder address, `TODO-sales-address@example.invalid`. Replace it in three
  places: `contact.js` (`CONTACT_EMAIL`), and the form's `action="mailto:…"` in `index.html` and
  `en/index.html`.
- **Claims.** Everything under "What's in it", "Your systems" and "Security" exists in the product
  today (see `plans/README.md` and `app/src/HelpView.tsx`). The "Coming soon" section describes
  `plans/21-autonomous-agents.md`, which is not built; keep it labelled as such, or remove it.
  When agents ship, move them out of that section.
- **Hosting.** The page says OneSpace runs "on your own server, or hosted for you", and with your
  own models or a hosted model provider (`SETUP.md`, layouts A–E). It does not offer a hosted
  service, plans or prices. If one is launched, say so here and on the page.
- The page has no customer names, logos, testimonials or figures. Add only real ones.
