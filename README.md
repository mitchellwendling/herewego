# Home Health Visit Map

A small, single-page web app for plotting patient/visit addresses on a map of
the **OH&ndash;KY&ndash;IN tri-state area** (Cincinnati). Type an address into the
form, and a pin drops on the map. Pins are saved on your own device and reappear
the next time you open the app.

There is **no server, no account, and no cloud** — everything runs in the
browser.

## How to run it

The app is just static files (`index.html`, `styles.css`, `app.js`). The most
reliable way to run it is from a tiny local web server so the address lookup
works smoothly.

### Option A — local server (recommended)

If you have Python installed (macOS and most Linux machines do):

```bash
cd herewego
python3 -m http.server 8000
```

Then open <http://localhost:8000> in your browser.

If you have Node.js instead:

```bash
cd herewego
npx serve
```

…and open the URL it prints.

### Option B — just open the file

You can also double-click `index.html` to open it directly in a browser. The map
and saved pins will work; address lookup *usually* works this way too, but if it
ever fails, use Option A instead.

## How to use it

1. Fill in the **street** and **city** (state defaults to OH; ZIP and nurse
   name are optional).
2. Click **Add to map**. The address is looked up and a pin appears.
3. Click any item in **Saved locations** to fly to its pin, or the ✕ to remove it.
4. Click a pin to see its name, address, and notes.

## Importing many addresses from a CSV

To add a whole list at once, use the **Import from CSV** card.

1. Click **Sample file** to download a template if you'd like a starting point.
2. Choose your `.csv` file and click **Import file**.
3. Each address is looked up and dropped on the map. A progress bar shows how
   far along it is, and you can **Cancel** at any time (pins added so far are
   kept).

The file needs a **header row**. Recognized column names (case-insensitive,
spaces/underscores ignored, common synonyms accepted):

| Field | Accepted headers | Required? |
|-------|------------------|-----------|
| Nurse name | `name`, `nurse`, `patient`, `client` | optional |
| Street | `street`, `address`, `address1` | yes* |
| City | `city`, `town` | yes* |
| State | `state`, `st` | optional |
| ZIP | `zip`, `zipcode`, `postal` | optional |
| Notes | `notes`, `comment`, `description` | optional |
| Latitude | `lat`, `latitude` | optional |
| Longitude | `lon`, `lng`, `longitude` | optional |

\* You need **either** `street` + `city` **or** `lat` + `lon`. If you provide
`lat`/`lon`, that row is placed directly with no address lookup (and no data
leaves the device for it).

Example:

```csv
name,street,city,state,zip,notes
Jane D.,312 Walnut St,Cincinnati,OH,45202,Morning visits
John S.,2200 Madison Rd,Cincinnati,OH,45208,"Use side door, ring bell"
```

Notes on import behavior:

- **Rate limit:** the free map service allows one lookup per second, so a large
  list takes roughly one second per address. You'll be warned before long
  imports.
- **Duplicates:** rows whose address (or coordinates) already exist on the map
  are skipped, so re-importing the same file won't create duplicate pins.
- Rows missing a usable address or that can't be found are reported as failures
  in the summary, and the rest still import.

## Where your data lives

- All locations are stored in your browser's `localStorage`, **only on this
  device**. Clearing your browser data for this site will erase them.
- To turn an address into map coordinates, the **address** (not the nurse
  name or notes) is sent to OpenStreetMap's free
  [Nominatim](https://nominatim.org/) geocoding service. Once saved, an address
  is never looked up again.

## Built with

- [Leaflet](https://leafletjs.com/) for the map
- [OpenStreetMap](https://www.openstreetmap.org/) tiles and Nominatim geocoding

Map data © OpenStreetMap contributors.
