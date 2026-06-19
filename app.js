(function () {
  "use strict";

  // --- Config ---
  var STORAGE_KEY = "hhw_locations_v1";
  var TRISTATE_CENTER = [39.1031, -84.512]; // Cincinnati, OH
  var DEFAULT_ZOOM = 10;

  // --- State ---
  var locations = [];
  var markers = new Map(); // id -> L.Marker
  var importing = false;
  var cancelRequested = false;

  // --- DOM ---
  var form = document.getElementById("address-form");
  var listEl = document.getElementById("location-list");
  var emptyEl = document.getElementById("empty-state");
  var statusEl = document.getElementById("form-status");
  var countEl = document.getElementById("location-count");
  var stateEl = document.getElementById("state");
  var submitBtn = form.querySelector('button[type="submit"]');

  var csvFileEl = document.getElementById("csv-file");
  var importBtn = document.getElementById("import-btn");
  var sampleBtn = document.getElementById("sample-csv");
  var importStatusEl = document.getElementById("import-status");
  var importProgressEl = document.getElementById("import-progress");
  var progressBarEl = document.getElementById("progress-bar");
  var progressLabelEl = document.getElementById("progress-label");
  var cancelImportBtn = document.getElementById("cancel-import");

  // --- Map ---
  var map = L.map("map").setView(TRISTATE_CENTER, DEFAULT_ZOOM);
  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution:
      '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  }).addTo(map);

  // --- Persistence ---
  function loadLocations() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      var parsed = raw ? JSON.parse(raw) : [];
      locations = Array.isArray(parsed) ? parsed : [];
    } catch (e) {
      console.error("Failed to load saved locations", e);
      locations = [];
    }
  }

  function saveLocations() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(locations));
    } catch (e) {
      console.error("Failed to save locations", e);
      setStatus("Could not save to this device's storage.", "error");
    }
  }

  // --- Helpers ---
  function makeId() {
    if (window.crypto && typeof window.crypto.randomUUID === "function") {
      return window.crypto.randomUUID();
    }
    return "id-" + Date.now() + "-" + Math.random().toString(16).slice(2);
  }

  function escapeHtml(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function addressLine(loc) {
    var cityState = [loc.city, loc.state].filter(Boolean).join(", ");
    var cityStateZip = (cityState + (loc.zip ? " " + loc.zip : "")).trim();
    return [loc.street, cityStateZip].filter(Boolean).join(", ");
  }

  function setStatus(message, kind) {
    statusEl.textContent = message || "";
    statusEl.className = "form-status" + (kind ? " " + kind : "");
  }

  function setLoading(isLoading) {
    submitBtn.disabled = isLoading;
    submitBtn.textContent = isLoading ? "Adding…" : "Add to map";
  }

  // A stable key used to detect duplicate locations: by address when we have
  // one, otherwise by rounded coordinates.
  function dedupeKey(loc) {
    var street = (loc.street || "").trim().toLowerCase();
    var city = (loc.city || "").trim().toLowerCase();
    if (street && city) {
      var state = (loc.state || "").trim().toLowerCase();
      var zip = (loc.zip || "").trim().toLowerCase();
      return [street, city, state, zip].join("|");
    }
    var lat = Number(loc.lat);
    var lon = Number(loc.lon);
    if (!isNaN(lat) && !isNaN(lon)) {
      return "geo:" + lat.toFixed(5) + "," + lon.toFixed(5);
    }
    return [street, city].join("|");
  }

  // --- Geocoding (OpenStreetMap Nominatim) ---
  // Note: only the address parts are sent here. Names and notes never leave
  // the device. Results are cached implicitly because we store lat/lon, so a
  // saved location is never geocoded again.

  // Nominatim's usage policy allows at most one request per second. This
  // throttle spaces out every request (single adds and bulk imports alike) so
  // we stay within that limit.
  var MIN_GEOCODE_INTERVAL = 1100; // ms
  var nextGeocodeAt = 0;
  function throttleGeocode() {
    var now = Date.now();
    var wait = Math.max(0, nextGeocodeAt - now);
    nextGeocodeAt = Math.max(now, nextGeocodeAt) + MIN_GEOCODE_INTERVAL;
    return new Promise(function (resolve) {
      window.setTimeout(resolve, wait);
    });
  }

  function geocodeOnce(params) {
    var url = "https://nominatim.openstreetmap.org/search?" + params.toString();
    return throttleGeocode()
      .then(function () {
        return fetch(url, { headers: { Accept: "application/json" } });
      })
      .then(function (res) {
        if (!res.ok) {
          throw new Error("Geocoder responded " + res.status);
        }
        return res.json();
      })
      .then(function (data) {
        return data && data.length ? data[0] : null;
      });
  }

  // OpenStreetMap stores 5-digit ZIPs, so reduce a ZIP+4 (e.g. "41048-1234")
  // to its 5-digit base for the lookup.
  function zip5(zip) {
    var digits = (zip || "").replace(/\D/g, "");
    return digits.length >= 5 ? digits.slice(0, 5) : digits;
  }

  function geocode(addr) {
    var zip = zip5(addr.zip);
    // Try a structured query first (most precise).
    var structured = new URLSearchParams({
      format: "jsonv2",
      countrycodes: "us",
      limit: "1",
    });
    if (addr.street) structured.set("street", addr.street);
    if (addr.city) structured.set("city", addr.city);
    if (addr.state) structured.set("state", addr.state);
    if (zip) structured.set("postalcode", zip);

    return geocodeOnce(structured)
      .then(function (hit) {
        if (hit) return hit;
        // Fall back to a free-form query if the structured lookup misses.
        var q = [addr.street, addr.city, addr.state, zip]
          .filter(Boolean)
          .join(", ");
        // Nominatim rejects a free-form `q` combined with the structured
        // `country` parameter (400). Use the `countrycodes` filter instead.
        var freeform = new URLSearchParams({
          format: "jsonv2",
          countrycodes: "us",
          limit: "1",
          q: q,
        });
        return geocodeOnce(freeform);
      })
      .then(function (hit) {
        if (!hit) return null;
        return {
          lat: parseFloat(hit.lat),
          lon: parseFloat(hit.lon),
          displayName: hit.display_name,
        };
      });
  }

  // --- Markers ---
  function popupHtml(loc) {
    var parts = [];
    if (loc.name) parts.push("<strong>" + escapeHtml(loc.name) + "</strong>");
    parts.push("<div>" + escapeHtml(addressLine(loc)) + "</div>");
    if (loc.notes) {
      parts.push('<div class="popup-notes">' + escapeHtml(loc.notes) + "</div>");
    }
    return parts.join("");
  }

  function addMarker(loc) {
    var marker = L.marker([loc.lat, loc.lon]).addTo(map);
    marker.bindPopup(popupHtml(loc));
    markers.set(loc.id, marker);
    return marker;
  }

  // Builds a location from address parts + coordinates, then stores, persists,
  // and drops a marker for it. Shared by the single-add form and CSV import.
  function commitLocation(addr, coords) {
    var loc = {
      id: makeId(),
      name: addr.name || "",
      street: addr.street || "",
      city: addr.city || "",
      state: addr.state || "",
      zip: addr.zip || "",
      notes: addr.notes || "",
      lat: coords.lat,
      lon: coords.lon,
      createdAt: new Date().toISOString(),
    };
    locations.push(loc);
    saveLocations();
    addMarker(loc);
    return loc;
  }

  // --- Rendering ---
  function render() {
    listEl.innerHTML = "";
    countEl.textContent = locations.length ? locations.length + " saved" : "";
    emptyEl.style.display = locations.length ? "none" : "block";

    var sorted = locations.slice().sort(function (a, b) {
      return (b.createdAt || "").localeCompare(a.createdAt || "");
    });

    sorted.forEach(function (loc) {
      var li = document.createElement("li");
      li.className = "location-item";

      var info = document.createElement("button");
      info.type = "button";
      info.className = "location-info";
      info.innerHTML =
        '<span class="loc-name">' +
        escapeHtml(loc.name || "Unnamed") +
        "</span>" +
        '<span class="loc-addr">' +
        escapeHtml(addressLine(loc)) +
        "</span>";
      info.addEventListener("click", function () {
        focusLocation(loc.id);
      });

      var del = document.createElement("button");
      del.type = "button";
      del.className = "location-delete";
      del.setAttribute("aria-label", "Delete " + (loc.name || "location"));
      del.title = "Delete";
      del.textContent = "✕";
      del.addEventListener("click", function () {
        deleteLocation(loc.id);
      });

      li.appendChild(info);
      li.appendChild(del);
      listEl.appendChild(li);
    });
  }

  function focusLocation(id) {
    var loc = locations.find(function (l) {
      return l.id === id;
    });
    var marker = markers.get(id);
    if (loc) {
      map.flyTo([loc.lat, loc.lon], Math.max(map.getZoom(), 14));
    }
    if (marker) {
      marker.openPopup();
    }
  }

  function deleteLocation(id) {
    var loc = locations.find(function (l) {
      return l.id === id;
    });
    var label = loc && loc.name ? '"' + loc.name + '"' : "this location";
    if (!window.confirm("Remove " + label + " from the map?")) {
      return;
    }
    var marker = markers.get(id);
    if (marker) {
      map.removeLayer(marker);
      markers.delete(id);
    }
    locations = locations.filter(function (l) {
      return l.id !== id;
    });
    saveLocations();
    render();
  }

  function fitToMarkers(markerList) {
    if (!markerList.length) return;
    var group = L.featureGroup(markerList);
    map.fitBounds(group.getBounds().pad(0.2), { maxZoom: 14 });
  }

  // --- Single-address form ---
  form.addEventListener("submit", function (e) {
    e.preventDefault();

    var data = new FormData(form);
    var addr = {
      name: (data.get("name") || "").toString().trim(),
      street: (data.get("street") || "").toString().trim(),
      city: (data.get("city") || "").toString().trim(),
      state: (data.get("state") || "").toString().trim(),
      zip: (data.get("zip") || "").toString().trim(),
      notes: (data.get("notes") || "").toString().trim(),
    };

    if (!addr.street || !addr.city) {
      setStatus("Please enter at least a street and city.", "error");
      return;
    }

    setLoading(true);
    setStatus("Looking up address…", "info");

    geocode(addr)
      .then(function (result) {
        if (!result) {
          setStatus(
            "Couldn't find that address. Double-check it and try again.",
            "error"
          );
          return;
        }
        var loc = commitLocation(addr, result);
        render();
        focusLocation(loc.id);
        form.reset();
        stateEl.value = "OH";
        setStatus("Added " + (loc.name || addressLine(loc)) + ".", "success");
      })
      .catch(function (err) {
        console.error(err);
        setStatus(
          "Something went wrong looking up that address. Check your internet connection and try again.",
          "error"
        );
      })
      .finally(function () {
        setLoading(false);
      });
  });

  // --- CSV import ---
  // Header names we recognize (matched case-insensitively, ignoring spaces,
  // underscores, dashes, and dots).
  var COLUMN_ALIASES = {
    name: ["name", "nurse", "nursename", "patient", "patientname", "client", "clientname", "fullname"],
    street: ["street", "address", "streetaddress", "addr", "address1", "street1", "line1"],
    city: ["city", "town"],
    state: ["state", "st", "province", "region"],
    zip: ["zip", "zipcode", "postalcode", "postal", "postcode"],
    notes: ["notes", "note", "comment", "comments", "description", "detail", "details"],
    lat: ["lat", "latitude"],
    lon: ["lon", "lng", "long", "longitude"],
  };

  function normalizeHeader(h) {
    return h.toLowerCase().replace(/[\s_\-.]/g, "");
  }

  function setImportStatus(message, kind) {
    importStatusEl.textContent = message || "";
    importStatusEl.className = "form-status" + (kind ? " " + kind : "");
  }

  // Minimal RFC 4180-ish CSV parser: handles quoted fields, escaped quotes
  // (""), commas and newlines inside quotes, and CRLF / CR / LF line endings.
  function parseCsv(text) {
    var rows = [];
    var row = [];
    var field = "";
    var inQuotes = false;
    var i = 0;

    function pushField() {
      row.push(field);
      field = "";
    }
    function pushRow() {
      pushField();
      rows.push(row);
      row = [];
    }

    while (i < text.length) {
      var ch = text.charAt(i);
      if (inQuotes) {
        if (ch === '"') {
          if (text.charAt(i + 1) === '"') {
            field += '"';
            i += 2;
            continue;
          }
          inQuotes = false;
          i += 1;
          continue;
        }
        field += ch;
        i += 1;
        continue;
      }
      if (ch === '"') {
        inQuotes = true;
        i += 1;
        continue;
      }
      if (ch === ",") {
        pushField();
        i += 1;
        continue;
      }
      if (ch === "\r") {
        pushRow();
        i += text.charAt(i + 1) === "\n" ? 2 : 1;
        continue;
      }
      if (ch === "\n") {
        pushRow();
        i += 1;
        continue;
      }
      field += ch;
      i += 1;
    }
    // Flush a trailing field/row when the file doesn't end with a newline.
    if (field.length > 0 || row.length > 0) {
      pushRow();
    }
    // Drop fully blank rows (e.g. a trailing newline).
    return rows.filter(function (r) {
      return r.some(function (c) {
        return c.trim() !== "";
      });
    });
  }

  // Turns parsed CSV rows into records keyed by our known fields.
  function mapRowsToRecords(rows) {
    if (!rows.length) {
      return { records: [], error: "The file is empty." };
    }

    var header = rows[0].map(normalizeHeader);
    var colIndex = {};
    Object.keys(COLUMN_ALIASES).forEach(function (field) {
      var aliases = COLUMN_ALIASES[field];
      for (var c = 0; c < header.length; c++) {
        if (aliases.indexOf(header[c]) !== -1) {
          colIndex[field] = c;
          break;
        }
      }
    });

    var hasAddress = colIndex.street != null && colIndex.city != null;
    var hasCoords = colIndex.lat != null && colIndex.lon != null;
    if (!hasAddress && !hasCoords) {
      return {
        records: [],
        error:
          "Couldn't find the expected columns. Add a header row with " +
          "'street' and 'city' (or 'lat' and 'lon').",
      };
    }

    function get(r, field) {
      var idx = colIndex[field];
      return idx != null && idx < r.length ? r[idx].trim() : "";
    }

    var records = rows.slice(1).map(function (r, n) {
      return {
        line: n + 2, // 1-based line number in the file, after the header
        name: get(r, "name"),
        street: get(r, "street"),
        city: get(r, "city"),
        state: get(r, "state"),
        zip: get(r, "zip"),
        notes: get(r, "notes"),
        lat: get(r, "lat"),
        lon: get(r, "lon"),
      };
    });
    return { records: records, error: null };
  }

  function parseCoord(value, min, max) {
    if (value === "" || value == null) return null;
    var n = parseFloat(value);
    if (isNaN(n) || n < min || n > max) return null;
    return n;
  }

  function readFileText(file) {
    if (typeof file.text === "function") {
      return file.text();
    }
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () {
        resolve(String(reader.result));
      };
      reader.onerror = function () {
        reject(reader.error);
      };
      reader.readAsText(file);
    });
  }

  function downloadSampleCsv() {
    var sample =
      "name,street,city,state,zip,notes\n" +
      "Jane D.,312 Walnut St,Cincinnati,OH,45202,Morning visits\n" +
      'John S.,2200 Madison Rd,Cincinnati,OH,45208,"Use side door, ring bell"\n' +
      "Mary P.,1 Levee Way,Newport,KY,41071,\n";
    var blob = new Blob([sample], { type: "text/csv;charset=utf-8" });
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = "home-health-sample.csv";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  function reportImportSummary(summary, cancelled) {
    var parts = [summary.added + " added"];
    if (summary.skipped) {
      parts.push(summary.skipped + " skipped (already on map)");
    }
    if (summary.failed) {
      parts.push(summary.failed + " failed");
    }
    var kind = summary.added ? "success" : summary.failed ? "error" : "info";
    var prefix = cancelled ? "Import cancelled — " : "Import complete — ";
    var message = prefix + parts.join(", ") + ".";
    if (summary.failures.length) {
      var shown = summary.failures.slice(0, 5).join("; ");
      var extra =
        summary.failures.length > 5
          ? " (+" + (summary.failures.length - 5) + " more)"
          : "";
      message += " Problems: " + shown + extra;
    }
    setImportStatus(message, kind);
  }

  // Processes records one at a time so geocoding stays within the rate limit.
  function runImport(records) {
    importing = true;
    cancelRequested = false;
    importBtn.disabled = true;
    csvFileEl.disabled = true;
    cancelImportBtn.disabled = false;
    importProgressEl.hidden = false;
    progressBarEl.style.width = "0%";

    // Pre-load keys of locations already on the map so re-imports skip them.
    var existingKeys = {};
    locations.forEach(function (l) {
      existingKeys[dedupeKey(l)] = true;
    });

    var added = [];
    var total = records.length;
    var summary = { added: 0, skipped: 0, failed: 0, failures: [] };

    function updateProgress(done) {
      var pct = total ? Math.round((done / total) * 100) : 100;
      progressBarEl.style.width = pct + "%";
      progressLabelEl.textContent = "Processing " + done + " of " + total + "…";
    }

    function finish() {
      importing = false;
      importProgressEl.hidden = true;
      csvFileEl.disabled = false;
      render();
      fitToMarkers(
        added.map(function (l) {
          return markers.get(l.id);
        })
      );
      reportImportSummary(summary, cancelRequested);
      // Clear the chosen file; disable the button until a new file is picked.
      csvFileEl.value = "";
      importBtn.disabled = true;
    }

    // Hop through a microtask between records so a long run of skipped/invalid
    // rows can't grow the call stack.
    function next(index) {
      return Promise.resolve().then(function () {
        return step(index);
      });
    }

    function step(index) {
      if (cancelRequested || index >= records.length) {
        finish();
        return;
      }
      updateProgress(index);

      var rec = records[index];
      var addr = {
        name: rec.name,
        street: rec.street,
        city: rec.city,
        state: rec.state,
        zip: rec.zip,
        notes: rec.notes,
      };
      var lat = parseCoord(rec.lat, -90, 90);
      var lon = parseCoord(rec.lon, -180, 180);
      var hasGivenCoords = lat != null && lon != null;

      if (!hasGivenCoords && (!addr.street || !addr.city)) {
        summary.failed += 1;
        summary.failures.push("Line " + rec.line + ": missing street/city");
        return next(index + 1);
      }

      var key = dedupeKey({
        street: addr.street,
        city: addr.city,
        state: addr.state,
        zip: addr.zip,
        lat: lat,
        lon: lon,
      });
      if (existingKeys[key]) {
        summary.skipped += 1;
        return next(index + 1);
      }
      existingKeys[key] = true;

      function accept(coords) {
        var loc = commitLocation(addr, coords);
        added.push(loc);
        summary.added += 1;
        return next(index + 1);
      }

      if (hasGivenCoords) {
        return accept({ lat: lat, lon: lon });
      }

      return geocode(addr)
        .then(function (result) {
          if (!result) {
            summary.failed += 1;
            summary.failures.push(
              "Line " + rec.line + ': couldn\'t find "' + addressLine(addr) + '"'
            );
            return next(index + 1);
          }
          return accept(result);
        })
        .catch(function (err) {
          console.error(err);
          summary.failed += 1;
          summary.failures.push("Line " + rec.line + ": lookup error");
          return next(index + 1);
        });
    }

    step(0);
  }

  csvFileEl.addEventListener("change", function () {
    importBtn.disabled = !(csvFileEl.files && csvFileEl.files.length);
    setImportStatus("", "");
  });

  importBtn.addEventListener("click", function () {
    if (importing) return;
    var file = csvFileEl.files && csvFileEl.files[0];
    if (!file) return;

    setImportStatus("Reading file…", "info");
    readFileText(file)
      .then(function (text) {
        var mapped = mapRowsToRecords(parseCsv(text));
        if (mapped.error) {
          setImportStatus(mapped.error, "error");
          return;
        }
        if (!mapped.records.length) {
          setImportStatus("No data rows found in the file.", "error");
          return;
        }

        var needLookup = mapped.records.filter(function (r) {
          return !(r.lat !== "" && r.lon !== "");
        }).length;
        var estSec = Math.ceil((needLookup * MIN_GEOCODE_INTERVAL) / 1000);
        if (estSec > 20) {
          var ok = window.confirm(
            "This file has " +
              mapped.records.length +
              " rows. Looking up " +
              needLookup +
              " addresses will take about " +
              estSec +
              " seconds (the map service limits us to one lookup per second). Continue?"
          );
          if (!ok) {
            setImportStatus("Import canceled.", "info");
            return;
          }
        }
        runImport(mapped.records);
      })
      .catch(function (err) {
        console.error(err);
        setImportStatus("Couldn't read that file.", "error");
      });
  });

  cancelImportBtn.addEventListener("click", function () {
    if (!importing) return;
    cancelRequested = true;
    cancelImportBtn.disabled = true;
    progressLabelEl.textContent = "Finishing current lookup…";
  });

  sampleBtn.addEventListener("click", downloadSampleCsv);

  // --- Init ---
  function init() {
    loadLocations();
    locations.forEach(addMarker);
    render();
    fitToMarkers(Array.from(markers.values()));
  }

  init();
})();
