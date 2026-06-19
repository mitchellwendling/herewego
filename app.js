(function () {
  "use strict";

  // --- Config ---
  var STORAGE_KEY = "hhw_locations_v1";
  var TRISTATE_CENTER = [39.1031, -84.512]; // Cincinnati, OH
  var DEFAULT_ZOOM = 10;

  // --- State ---
  var locations = [];
  var markers = new Map(); // id -> L.Marker

  // --- DOM ---
  var form = document.getElementById("address-form");
  var listEl = document.getElementById("location-list");
  var emptyEl = document.getElementById("empty-state");
  var statusEl = document.getElementById("form-status");
  var countEl = document.getElementById("location-count");
  var stateEl = document.getElementById("state");
  var submitBtn = form.querySelector('button[type="submit"]');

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

  // --- Geocoding (OpenStreetMap Nominatim) ---
  // Note: only the address parts are sent here. Names and notes never leave
  // the device. Results are cached implicitly because we store lat/lon, so a
  // saved location is never geocoded again.
  function geocodeOnce(params) {
    var url = "https://nominatim.openstreetmap.org/search?" + params.toString();
    return fetch(url, { headers: { Accept: "application/json" } }).then(function (res) {
      if (!res.ok) {
        throw new Error("Geocoder responded " + res.status);
      }
      return res.json();
    }).then(function (data) {
      return data && data.length ? data[0] : null;
    });
  }

  function geocode(addr) {
    // Try a structured query first (most precise).
    var structured = new URLSearchParams({
      format: "jsonv2",
      country: "US",
      limit: "1",
    });
    if (addr.street) structured.set("street", addr.street);
    if (addr.city) structured.set("city", addr.city);
    if (addr.state) structured.set("state", addr.state);
    if (addr.zip) structured.set("postalcode", addr.zip);

    return geocodeOnce(structured).then(function (hit) {
      if (hit) return hit;
      // Fall back to a free-form query if the structured lookup misses.
      var q = [addr.street, addr.city, addr.state, addr.zip]
        .filter(Boolean)
        .join(", ");
      var freeform = new URLSearchParams({
        format: "jsonv2",
        country: "US",
        limit: "1",
        q: q,
      });
      return geocodeOnce(freeform);
    }).then(function (hit) {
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

  // --- Form handling ---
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
        var loc = {
          id: makeId(),
          name: addr.name,
          street: addr.street,
          city: addr.city,
          state: addr.state,
          zip: addr.zip,
          notes: addr.notes,
          lat: result.lat,
          lon: result.lon,
          createdAt: new Date().toISOString(),
        };
        locations.push(loc);
        saveLocations();
        addMarker(loc);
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

  // --- Init ---
  function init() {
    loadLocations();
    locations.forEach(addMarker);
    render();
    if (markers.size) {
      var group = L.featureGroup(Array.from(markers.values()));
      map.fitBounds(group.getBounds().pad(0.2), { maxZoom: 14 });
    }
  }

  init();
})();
