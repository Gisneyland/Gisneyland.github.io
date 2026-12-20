// Screening place + location/nationality pickers for the questionnaire
// (#109 工作包7 結構拆分). Loaded only on /hiva/; exposes
// window.QuestionnairePlace. No shared mutable state with other modules.
(function (global) {
  'use strict';
const taiwanAdminLocations = [
  '基隆市', '臺北市', '新北市', '桃園市', '新竹市', '新竹縣', '苗栗縣',
  '臺中市', '彰化縣', '南投縣', '雲林縣', '嘉義市', '嘉義縣', '臺南市',
  '高雄市', '屏東縣', '宜蘭縣', '花蓮縣', '臺東縣', '澎湖縣', '金門縣', '連江縣', '其他'
];

function applyPreferredScreeningPlace(staffSessionReady) {
  const input = document.getElementById('screening_place');
  const status = document.getElementById('screening-place-status');
  if (!input) return;
  staffSessionReady.then(staffState => {
    const preferences = staffState.screeningPreferences;
    if (staffState.state !== 'staff' || !preferences || input.value.trim()) return;

    const rules = Array.isArray(preferences.rules)
      ? preferences.rules
      : preferences.place && Array.isArray(preferences.weekdays)
        ? [{
          frequency: 'weekly',
          weekdays: preferences.weekdays,
          place: preferences.place,
          startTime: preferences.startTime,
          endTime: preferences.endTime
        }]
        : [];
    if (!rules.length) return;

    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Taipei', weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
    }).formatToParts(new Date()).filter(part => part.type !== 'literal').map(part => [part.type, part.value]));
    const weekdayNumbers = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
    const currentMinutes = Number(parts.hour) * 60 + Number(parts.minute);
    const weekday = weekdayNumbers[parts.weekday];
    const dayOfMonth = Number(parts.day);
    const daysInMonth = new Date(Date.UTC(Number(parts.year), Number(parts.month), 0)).getUTCDate();
    const matchingRules = rules.filter(rule => {
      if (!rule.place?.label || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(rule.startTime || '')
        || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(rule.endTime || '')
        || rule.startTime >= rule.endTime) return false;
      const startMinutes = Number(rule.startTime.slice(0, 2)) * 60 + Number(rule.startTime.slice(3, 5));
      const endMinutes = Number(rule.endTime.slice(0, 2)) * 60 + Number(rule.endTime.slice(3, 5));
      if (currentMinutes < startMinutes || currentMinutes >= endMinutes) return false;
      if (rule.frequency === 'weekly') {
        return Array.isArray(rule.weekdays) && rule.weekdays.includes(weekday);
      }
      if (rule.frequency !== 'monthly' || Number(rule.weekday) !== weekday) return false;
      if (Number(rule.ordinal) === -1) return dayOfMonth + 7 > daysInMonth;
      return Number.isInteger(Number(rule.ordinal))
        && Math.floor((dayOfMonth - 1) / 7) + 1 === Number(rule.ordinal);
    });
    const matchingPlaces = new Map(matchingRules.map(rule => [
      `${rule.place.label}|${rule.place.coordinates?.join(',') || ''}`,
      rule.place
    ]));
    if (matchingPlaces.size !== 1) return;

    const place = [...matchingPlaces.values()][0];
    input.value = place.label;
    const coordinatesInput = document.getElementById('screening_place_coordinates');
    if (coordinatesInput) {
      const coordinates = place.coordinates;
      coordinatesInput.value = Array.isArray(coordinates) && coordinates.length === 2
        && coordinates.every(Number.isFinite)
        && Math.abs(coordinates[0]) <= 180 && Math.abs(coordinates[1]) <= 90
        ? coordinates.map(value => value.toFixed(6)).join(',')
        : '';
    }
    if (status) {
      status.textContent = '已依目前日期與時段帶入常用地點；你仍可修改。';
      status.hidden = false;
    }
  }).catch(() => {});
}

function initializeScreeningPlace(inputId = 'screening_place', idPrefix = 'screening-place', locateButtonId = 'screening-locate-button') {
  const input = document.getElementById(inputId);
  const locateButton = document.getElementById(locateButtonId);
  const coordinatesInput = document.getElementById(`${inputId}_coordinates`);
  const suggestions = document.getElementById(`${idPrefix}-suggestions`);
  const status = document.getElementById(`${idPrefix}-status`);
  const map = document.getElementById(`${idPrefix}-map`);
  const mapCanvas = document.getElementById(`${idPrefix}-map-canvas`);
  const infoButton = document.getElementById(`${idPrefix}-info-button`);
  const infoPopover = document.getElementById(`${idPrefix}-info-popover`);
  if (!input || !locateButton || !suggestions || !status || !map || !mapCanvas || !infoButton || !infoPopover) return;
  let localPlaces = [];
  try {
    localPlaces = JSON.parse(document.getElementById('screening-place-local-data')?.textContent || '[]');
  } catch {
    localPlaces = [];
  }

  let currentPosition = null;
  let debounceTimer = null;
  let nominatimTimer = null;
  let photonRequest = null;
  let nominatimRequest = null;
  let searchRevision = 0;
  let locationRevision = 0;
  let lastLocatedLabel = '';
  let leafletMap = null;
  let placeMarker = null;
  const infoContainer = infoButton.parentElement;
  let infoPointerType = 'mouse';

  const showLocationError = message => {
    status.textContent = message;
    status.hidden = false;
  };

  const clearLocationError = () => {
    status.textContent = '';
    status.hidden = true;
  };

  const setInfoOpen = isOpen => {
    infoPopover.hidden = !isOpen;
    infoButton.setAttribute('aria-expanded', String(isOpen));
  };

  const featureLabel = feature => {
    const properties = feature?.properties || {};
    const parts = [properties.name, properties.housenumber, properties.street, properties.district, properties.city, properties.county, properties.state]
      .map(value => String(value || '').trim())
      .filter((value, index, values) => value && values.indexOf(value) === index);
    return parts.join('、');
  };

  const reverseGeocode = async coordinates => {
    const [longitude, latitude] = coordinates || [];
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return '';
    try {
      const params = new URLSearchParams({ lat: String(latitude), lon: String(longitude) });
      const response = await fetch(`https://photon.komoot.io/reverse?${params}`);
      if (response.ok) {
        const result = await response.json();
        const label = featureLabel(result.features?.[0]);
        if (label) return label;
      }
    } catch {
    }
    try {
      const params = new URLSearchParams({
        lat: String(latitude),
        lon: String(longitude),
        format: 'jsonv2',
        addressdetails: '1',
        'accept-language': 'zh-TW'
      });
      const response = await fetch(`https://nominatim.openstreetmap.org/reverse?${params}`);
      if (!response.ok) return '';
      return nominatimLabel(await response.json());
    } catch {
      return '';
    }
  };

  // 儲存選定地點的座標，讓後台熱區不必只靠文字比對。
  let coordinatesLabel = '';
  const syncCoordinates = () => {
    if (!coordinatesInput) return;
    coordinatesInput.value = currentPosition && input.value.trim()
      ? currentPosition.map(value => Number(value).toFixed(6)).join(',')
      : '';
    coordinatesLabel = input.value;
  };

  const chooseMapPoint = async coordinates => {
    const revision = ++locationRevision;
    currentPosition = coordinates;
    input.value = `${coordinates[1].toFixed(5)}, ${coordinates[0].toFixed(5)}`;
    lastLocatedLabel = input.value;
    syncCoordinates();
    const label = await reverseGeocode(coordinates);
    if (revision !== locationRevision) return;
    if (label) {
      input.value = label;
      lastLocatedLabel = label;
      syncCoordinates();
    }
  };

  const showMap = coordinates => {
    const [longitude, latitude] = coordinates || [];
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return;
    map.hidden = false;
    if (!window.L) {
      // Leaflet loads lazily (#109 工作包4): entering step 4 preloads
      // it, and picking a place before it arrives waits here instead.
      // A failed load is evicted by LazyLibs, so the next pick retries;
      // the chosen place and coordinates are already recorded either way.
      window.LazyLibs?.ensure('leaflet')
        .then(() => { if (!map.hidden) showMap(coordinates); })
        .catch(() => {});
      return;
    }
    if (!leafletMap) {
      leafletMap = window.L.map(mapCanvas, { scrollWheelZoom: false }).setView([latitude, longitude], 16);
      window.L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
      }).addTo(leafletMap);
      placeMarker = window.L.marker([latitude, longitude], { draggable: true }).addTo(leafletMap);
      const updateFromMap = position => chooseMapPoint([position.lng, position.lat]);
      placeMarker.on('dragend', () => updateFromMap(placeMarker.getLatLng()));
      leafletMap.on('click', event => {
        placeMarker.setLatLng(event.latlng);
        updateFromMap(event.latlng);
      });
    } else {
      leafletMap.setView([latitude, longitude], 16);
      placeMarker.setLatLng([latitude, longitude]);
    }
    window.requestAnimationFrame(() => leafletMap.invalidateSize());
  };

  const closeSuggestions = () => {
    suggestions.hidden = true;
    input.setAttribute('aria-expanded', 'false');
  };

  const renderSuggestions = places => {
    suggestions.replaceChildren();
    places.forEach(place => {
      const option = document.createElement('button');
      option.type = 'button';
      option.className = 'screening-place-option';
      option.setAttribute('role', 'option');
      const label = document.createElement('span');
      label.className = 'screening-place-option-name';
      label.textContent = place.label;
      const source = document.createElement('small');
      source.className = 'screening-place-option-source';
      source.textContent = place.sources.join(' + ');
      option.append(label, source);
      option.addEventListener('pointerdown', event => event.preventDefault());
      option.addEventListener('click', () => {
        locationRevision += 1;
        input.value = place.label;
        lastLocatedLabel = '';
        currentPosition = place.coordinates;
        if (currentPosition) showMap(currentPosition);
        syncCoordinates();
        clearLocationError();
        closeSuggestions();
      });
      suggestions.append(option);
    });
    suggestions.hidden = suggestions.childElementCount === 0;
    input.setAttribute('aria-expanded', String(!suggestions.hidden));
  };

  const photonPlacesFrom = features => features.map(feature => ({
    label: featureLabel(feature),
    coordinates: feature.geometry?.coordinates,
    sources: ['Photon']
  })).filter(place => place.label && place.coordinates?.length === 2);

  const nominatimLabel = item => {
    const address = item.address || {};
    const street = [address.road, address.house_number].filter(Boolean).join(' ');
    const parts = [item.name, street, address.neighbourhood, address.suburb,
      address.city || address.town || address.village || address.municipality,
      address.county, address.state]
      .map(value => String(value || '').trim())
      .filter((value, index, values) => value && values.indexOf(value) === index);
    return parts.join('、') || item.display_name || '';
  };

  const nominatimPlacesFrom = items => items.map(item => ({
    label: nominatimLabel(item),
    coordinates: [Number(item.lon), Number(item.lat)],
    sources: ['Nominatim']
  })).filter(place => place.label && place.coordinates.every(Number.isFinite));

  const localPlacesFor = query => {
    const normalizedQuery = query.toLocaleLowerCase().replace(/[\s、,，.-]/g, '');
    if (normalizedQuery.length < 2) return [];
    return localPlaces.filter(place => [place.name, place.label,
      ...(Array.isArray(place.aliases) ? place.aliases : [])].some(alias =>
      String(alias || '').toLocaleLowerCase().replace(/[\s、,，.-]/g, '').includes(normalizedQuery)
    )).map(place => ({
      label: place.label || place.name,
      coordinates: place.coordinates.map(Number),
      // Tolerate a hand-edited scalar sources value instead of breaking search.
      sources: Array.isArray(place.sources) ? place.sources : [place.sources || '在地地標']
    }));
  };

  const mergePlaces = (photonPlaces, nominatimPlaces, localCandidates = []) => {
    const merged = photonPlaces.map(place => ({ ...place, sources: [...place.sources] }));
    [...nominatimPlaces, ...localCandidates].forEach(place => {
      const key = place.label.toLocaleLowerCase().replace(/[\s、,，.-]/g, '');
      const nameKey = place.label.split('、')[0].toLocaleLowerCase().replace(/[\s,，.-]/g, '');
      const matchingPlace = merged.find(candidate => {
        const distance = Math.hypot(
            (candidate.coordinates[1] - place.coordinates[1]) * 111000,
            (candidate.coordinates[0] - place.coordinates[0]) * 111000 * Math.cos(place.coordinates[1] * Math.PI / 180)
          );
        const localMatch = (candidate.sources.includes('在地地標') || place.sources.includes('在地地標')) && distance < 80;
        return candidate.label.toLocaleLowerCase().replace(/[\s、,，.-]/g, '') === key
          || localMatch
          || (candidate.label.split('、')[0].toLocaleLowerCase().replace(/[\s,，.-]/g, '') === nameKey && distance < 80);
      });
      if (matchingPlace) {
        matchingPlace.sources = [...new Set([...matchingPlace.sources, ...place.sources])];
        if (place.sources.includes('在地地標')) {
          matchingPlace.label = place.label;
          matchingPlace.coordinates = place.coordinates;
        }
      }
      else merged.push(place);
    });
    return merged.slice(0, 8);
  };

  const searchPlaces = async query => {
    const revision = ++searchRevision;
    clearTimeout(nominatimTimer);
    photonRequest?.abort();
    nominatimRequest?.abort();
    if (query.length < 2) {
      closeSuggestions();
      return;
    }
    let photonPlaces = [];
    let nominatimPlaces = [];
    const localCandidates = localPlacesFor(query);
    renderSuggestions(mergePlaces(photonPlaces, nominatimPlaces, localCandidates));
    photonRequest = new AbortController();
    const params = new URLSearchParams({ q: query, limit: '6' });
    const searchOrigin = currentPosition || [120.9718535, 24.8035879];
    params.set('lon', String(searchOrigin[0]));
    params.set('lat', String(searchOrigin[1]));
    const photonLookup = (async () => {
      try {
        const response = await fetch(`https://photon.komoot.io/api/?${params}`, { signal: photonRequest.signal });
        if (response.ok && revision === searchRevision) {
          const result = await response.json();
          photonPlaces = photonPlacesFrom(result.features || []);
          renderSuggestions(mergePlaces(photonPlaces, nominatimPlaces, localCandidates));
        }
      } catch (error) {
        if (error.name !== 'AbortError' && revision === searchRevision) closeSuggestions();
      }
    })();

    nominatimTimer = setTimeout(async () => {
      nominatimRequest = new AbortController();
      const params = new URLSearchParams({
        q: query,
        format: 'jsonv2',
        addressdetails: '1',
        limit: '6',
        countrycodes: 'tw',
        'accept-language': 'zh-TW'
      });
      try {
        const response = await fetch(`https://nominatim.openstreetmap.org/search?${params}`, { signal: nominatimRequest.signal });
        if (!response.ok || revision !== searchRevision) return;
        nominatimPlaces = nominatimPlacesFrom(await response.json());
        renderSuggestions(mergePlaces(photonPlaces, nominatimPlaces, localCandidates));
      } catch (error) {
        if (error.name !== 'AbortError' && revision === searchRevision && photonPlaces.length) {
          renderSuggestions(photonPlaces);
        }
      }
    }, 1200);
    await photonLookup;
  };

  input.addEventListener('input', () => {
    locationRevision += 1;
    if (input.value !== lastLocatedLabel) lastLocatedLabel = '';
    if (coordinatesInput && input.value !== coordinatesLabel) coordinatesInput.value = '';
    clearTimeout(nominatimTimer);
    photonRequest?.abort();
    nominatimRequest?.abort();
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => searchPlaces(input.value.trim()), 350);
  });
  input.addEventListener('keydown', event => {
    if (event.key === 'ArrowDown' && !suggestions.hidden) {
      event.preventDefault();
      suggestions.querySelector('button')?.focus();
    } else if (event.key === 'Escape') closeSuggestions();
  });
  input.addEventListener('focus', () => {
    if (currentPosition) showMap(currentPosition);
  });

  locateButton.addEventListener('click', () => {
    const revision = ++locationRevision;
    if (!navigator.geolocation) {
      showLocationError('此瀏覽器不支援定位，請直接輸入地點。');
      return;
    }
    clearLocationError();
    locateButton.disabled = true;
    navigator.geolocation.getCurrentPosition(position => {
      locateButton.disabled = false;
      if (revision !== locationRevision) return;
      const coordinates = [position.coords.longitude, position.coords.latitude];
      showMap(coordinates);
      chooseMapPoint(coordinates);
    }, error => {
      locateButton.disabled = false;
      if (revision !== locationRevision) return;
      showLocationError(error.code === 1
        ? '未取得定位權限，仍可直接輸入或搜尋地點。'
        : '目前無法取得位置，請直接輸入或搜尋地點。');
    }, { enableHighAccuracy: false, maximumAge: 60000, timeout: 10000 });
  });

  infoContainer.addEventListener('pointerenter', event => {
    if (event.pointerType === 'mouse') setInfoOpen(true);
  });
  infoContainer.addEventListener('pointerleave', event => {
    if (event.pointerType === 'mouse') setInfoOpen(false);
  });
  infoButton.addEventListener('pointerdown', event => {
    infoPointerType = event.pointerType;
  });
  infoButton.addEventListener('focus', () => setInfoOpen(true));
  infoButton.addEventListener('click', event => {
    if (infoPointerType === 'touch' || infoPointerType === 'pen') {
      setInfoOpen(infoPopover.hidden);
    } else if (event.detail === 0) {
      setInfoOpen(true);
    }
  });
  const onDocumentKeydown = event => {
    if (event.key === 'Escape') {
      closeSuggestions();
      setInfoOpen(false);
    }
  };
  const onDocumentPointerdown = event => {
    if (!input.contains(event.target) && !suggestions.contains(event.target)) closeSuggestions();
    if (!infoContainer.contains(event.target)) setInfoOpen(false);
  };
  document.addEventListener('keydown', onDocumentKeydown);
  document.addEventListener('pointerdown', onDocumentPointerdown);

  const reset = () => {
    clearTimeout(debounceTimer);
    clearTimeout(nominatimTimer);
    photonRequest?.abort();
    nominatimRequest?.abort();
    searchRevision += 1;
    locationRevision += 1;
    locateButton.disabled = false;
    currentPosition = null;
    lastLocatedLabel = '';
    if (coordinatesInput) coordinatesInput.value = '';
    closeSuggestions();
    clearLocationError();
    map.hidden = true;
    setInfoOpen(false);
  };
  const form = input.form;
  form?.addEventListener('reset', reset);
  // 動態新增／移除的欄位需要解除全域監聽並釋放地圖。
  reset.destroy = () => {
    reset();
    form?.removeEventListener('reset', reset);
    document.removeEventListener('keydown', onDocumentKeydown);
    document.removeEventListener('pointerdown', onDocumentPointerdown);
    leafletMap?.remove();
    leafletMap = null;
  };
  return reset;
}

function initializeLocationPickers(locations) {
  ['hometown', 'residence'].forEach(inputId => {
    const input = document.getElementById(inputId);
    if (!input) return;

    const listbox = document.createElement('div');
    listbox.id = `${inputId}-options`;
    listbox.className = 'location-options';
    listbox.setAttribute('role', 'listbox');
    listbox.hidden = true;
    document.body.append(listbox);

    let activeIndex = -1;
    const getOptions = () => Array.from(listbox.querySelectorAll('[role="option"]'));
    const close = () => {
      listbox.hidden = true;
      input.setAttribute('aria-expanded', 'false');
      input.removeAttribute('aria-activedescendant');
      activeIndex = -1;
    };
    const positionListbox = () => {
      if (listbox.hidden) return;
      const rect = input.getBoundingClientRect();
      const spaceBelow = window.innerHeight - rect.bottom - 8;
      const spaceAbove = rect.top - 8;
      const openAbove = spaceBelow < 180 && spaceAbove > spaceBelow;
      const availableSpace = openAbove ? spaceAbove : spaceBelow;
      const maxHeight = Math.max(96, Math.min(240, availableSpace));
      listbox.style.left = `${rect.left}px`;
      listbox.style.width = `${rect.width}px`;
      listbox.style.maxHeight = `${maxHeight}px`;
      listbox.style.top = openAbove ? `${Math.max(8, rect.top - maxHeight - 4)}px` : `${rect.bottom + 4}px`;
    };
    const choose = value => {
      input.value = value;
      input.setCustomValidity('');
      input.dispatchEvent(new Event('change', { bubbles: true }));
      close();
    };
    const render = query => {
      const normalizedQuery = query.trim().toLocaleLowerCase();
      const matches = locations.filter(location => location.toLocaleLowerCase().includes(normalizedQuery));
      listbox.replaceChildren();
      activeIndex = -1;
      matches.forEach((location, index) => {
        const option = document.createElement('button');
        option.type = 'button';
        option.id = `${inputId}-option-${index}`;
        option.className = 'location-option';
        option.setAttribute('role', 'option');
        option.setAttribute('aria-selected', 'false');
        option.textContent = location;
        option.addEventListener('pointerdown', event => event.preventDefault());
        option.addEventListener('click', () => choose(location));
        listbox.append(option);
      });
      if (!matches.length) {
        const emptyMessage = document.createElement('span');
        emptyMessage.className = 'location-no-results';
        emptyMessage.textContent = '沒有符合的縣市';
        listbox.append(emptyMessage);
      }
      listbox.hidden = false;
      input.setAttribute('aria-expanded', 'true');
      positionListbox();
    };

    input.addEventListener('focus', () => render(input.value));
    input.addEventListener('pointerdown', () => render(input.value));
    input.addEventListener('input', () => {
      input.setCustomValidity('');
      render(input.value);
    });
    input.addEventListener('change', close);
    input.addEventListener('keydown', event => {
      const options = getOptions();
      if (event.key === 'Escape') close();
      else if (event.key === 'ArrowDown' && options.length) {
        event.preventDefault();
        activeIndex = Math.min(activeIndex + 1, options.length - 1);
      } else if (event.key === 'ArrowUp' && options.length) {
        event.preventDefault();
        activeIndex = Math.max(activeIndex - 1, 0);
      } else if (event.key === 'Enter' && !listbox.hidden && activeIndex >= 0) {
        event.preventDefault();
        choose(options[activeIndex].textContent);
        return;
      } else return;

      options.forEach((option, index) => {
        const isActive = index === activeIndex;
        option.classList.toggle('is-active', isActive);
        option.setAttribute('aria-selected', String(isActive));
      });
      if (activeIndex >= 0) input.setAttribute('aria-activedescendant', options[activeIndex].id);
      else input.removeAttribute('aria-activedescendant');
    });
    document.addEventListener('pointerdown', event => {
      if (!input.contains(event.target) && !listbox.contains(event.target)) close();
    });
    window.addEventListener('resize', positionListbox);
    window.addEventListener('scroll', positionListbox, true);
  });
}

function initializeNationalityPicker() {
  const options = document.getElementById('nationality-options');
  const search = document.getElementById('nationality-search');
  if (!options || !search) return;

  const countryCodes = `AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS XK YE YT ZA ZM ZW`.split(/\s+/);
  const restrictedDualCitizenship = new Set([
    'AE', 'AF', 'AT', 'BH', 'BN', 'CN', 'ID', 'IN', 'IR', 'JP', 'KW', 'LA',
    'MM', 'MY', 'NP', 'OM', 'QA', 'SA', 'SG', 'VN'
  ]);
  const regionNames = new Intl.DisplayNames(['zh-TW'], { type: 'region' });

  countryCodes.forEach(code => {
    const countryName = regionNames.of(code) || code;
    const label = document.createElement('label');
    const checkbox = document.createElement('input');
    const text = document.createElement('span');
    checkbox.type = 'checkbox';
    checkbox.name = 'nationality[]';
    checkbox.value = code;
    checkbox.dataset.nationalityName = countryName;
    text.textContent = countryName;
    label.dataset.searchText = `${countryName} ${code}`.toLocaleLowerCase();
    label.append(checkbox, text);
    options.append(label);
  });

  const selectedContainer = document.getElementById('nationality-selected');
  const message = document.getElementById('nationality-message');
  const updateSelected = () => {
    selectedContainer.replaceChildren();
    options.querySelectorAll('input:checked').forEach(checkbox => {
      const removeButton = document.createElement('button');
      removeButton.type = 'button';
      removeButton.className = 'selected-value';
      removeButton.dataset.removeNationality = checkbox.value;
      removeButton.setAttribute('aria-label', `移除國籍 ${checkbox.dataset.nationalityName}`);
      removeButton.textContent = `${checkbox.dataset.nationalityName} ×`;
      selectedContainer.append(removeButton);
    });
  };
  let nationalityTouched = false;
  let suggestedNationalityCode = null;
  const languageRegions = { zh: 'TW', en: 'US', id: 'ID', th: 'TH', vi: 'VN', my: 'MM', tl: 'PH', km: 'KH', bn: 'BD' };
  const suggestNationality = language => {
    if (nationalityTouched) return;
    if (suggestedNationalityCode) {
      const previousSuggestion = options.querySelector(`input[value="${suggestedNationalityCode}"]`);
      if (previousSuggestion) previousSuggestion.checked = false;
    }
    suggestedNationalityCode = null;

    const selectedLanguage = String(language || '').toLowerCase();
    const languageCode = selectedLanguage.split('-')[0];
    const explicitRegion = selectedLanguage.split('-')[1]?.toUpperCase();
    let browserLocale;
    try { browserLocale = new Intl.Locale(navigator.language || 'zh-TW'); } catch { browserLocale = null; }
    const browserRegion = browserLocale?.region?.toUpperCase();
    const region = explicitRegion && countryCodes.includes(explicitRegion)
      ? explicitRegion
      : browserLocale?.language === languageCode && countryCodes.includes(browserRegion)
        ? browserRegion
        : languageRegions[languageCode];
    const checkbox = region && options.querySelector(`input[value="${region}"]`);
    if (!checkbox) {
      updateSelected();
      return;
    }
    checkbox.checked = true;
    suggestedNationalityCode = region;
    updateSelected();
  };

  document.addEventListener('site-language-change', event => suggestNationality(event.detail?.language));

  search.addEventListener('input', () => {
    const query = search.value.trim().toLocaleLowerCase();
    options.querySelectorAll('label').forEach(label => {
      label.hidden = query !== '' && !label.dataset.searchText.includes(query);
    });
  });

  options.addEventListener('change', event => {
    const checkbox = event.target;
    if (checkbox.type !== 'checkbox') return;
    nationalityTouched = true;
    const exclusiveSelected = Array.from(options.querySelectorAll('input:checked'))
      .find(item => item !== checkbox && restrictedDualCitizenship.has(item.value));
    if (checkbox.checked && restrictedDualCitizenship.has(checkbox.value)) {
      options.querySelectorAll('input:checked').forEach(item => {
        if (item !== checkbox) item.checked = false;
      });
      message.textContent = `${checkbox.dataset.nationalityName} 已設為唯一國籍。`;
    } else if (checkbox.checked && exclusiveSelected) {
      checkbox.checked = false;
      message.textContent = `請先移除 ${exclusiveSelected.dataset.nationalityName}，再選擇其他國籍。`;
    } else {
      message.textContent = '';
    }
    updateSelected();
  });

  selectedContainer.addEventListener('click', event => {
    const code = event.target.dataset.removeNationality;
    const checkbox = code && options.querySelector(`input[value="${code}"]`);
    if (checkbox) {
      checkbox.checked = false;
      checkbox.dispatchEvent(new Event('change', { bubbles: true }));
    }
  });
}

  global.QuestionnairePlace = Object.freeze({
    locations: taiwanAdminLocations,
    applyPreferred: applyPreferredScreeningPlace,
    initializeScreeningPlace,
    initializeLocationPickers,
    initializeNationalityPicker
  });
})(globalThis);
