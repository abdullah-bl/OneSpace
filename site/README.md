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

## Before publishing

- **Contact address.** The form has no backend. It opens the visitor's email program with a
  message to a placeholder address, `TODO-sales-address@example.invalid`. Replace it in three
  places: `contact.js` (`CONTACT_EMAIL`), and the form's `action="mailto:…"` in `index.html` and
  `en/index.html`.
- **Claims.** Everything under "What's in it", "Your systems" and "Security" exists in the product
  today (see `plans/README.md` and `app/src/HelpView.tsx`). The "Coming soon" section describes
  `plans/21-autonomous-agents.md`, which is not built; keep it labelled as such, or remove it.
  When agents ship, move them out of that section.
- The page has no customer names, logos, testimonials or figures. Add only real ones.
