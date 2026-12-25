(function (root) {
  const DEFAULT_CENTER = [24.8036, 120.9719];

  function normalize(value) {
    return String(value || '').normalize('NFKC').toLocaleLowerCase().replace(/[\s、，,。.-]/g, '');
  }

  function isFiniteCoordinate(value) {
    if (typeof value === 'number') return Number.isFinite(value);
    if (typeof value !== 'string' || value.trim() === '') return false;
    return Number.isFinite(Number(value));
  }

  function validCoordinates(value) {
    return Array.isArray(value) && value.length === 2 && value.every(isFiniteCoordinate)
      && Math.abs(Number(value[0])) <= 180 && Math.abs(Number(value[1])) <= 90;
  }

  // 與前台問卷相同：可輸入搜尋、選擇常用地標、點選／拖曳小地圖或使用目前位置。
  function create({ value = '', coordinates = null, localPlaces = [], fieldKey = 'screening_place', mapLabel = '篩檢地點地圖' } = {}) {
    const state = {
      coordinates: validCoordinates(coordinates) ? coordinates.map(Number) : null,
      map: null, marker: null, search: null, reverse: null, revision: 0
    };
    const element = document.createElement('div');
    element.className = 'response-place-picker';
    element.dataset.editKind = 'place';

    const controls = document.createElement('div');
    controls.className = 'screening-plan-place-controls';
    const pickerBox = document.createElement('div');
    pickerBox.className = 'screening-plan-place-picker';
    const input = document.createElement('input');
    input.type = 'search';
    input.maxLength = 300;
    input.autocomplete = 'off';
    input.placeholder = '輸入地址或選擇地標';
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-labelledby', `response-edit-label-${fieldKey}`);
    input.setAttribute('aria-autocomplete', 'list');
    input.setAttribute('aria-expanded', 'false');
    input.value = value;
    const options = document.createElement('div');
    options.className = 'screening-plan-place-options';
    options.setAttribute('role', 'listbox');
    options.hidden = true;
    pickerBox.append(input, options);
    const searchButton = document.createElement('button');
    searchButton.type = 'button';
    searchButton.className = 'admin-button secondary icon-only';
    searchButton.title = searchButton.ariaLabel = '搜尋地點並在地圖顯示';
    searchButton.innerHTML = '<span class="material-icons notranslate" translate="no" aria-hidden="true">search</span>';
    controls.append(pickerBox, searchButton);

    const actions = document.createElement('div');
    actions.className = 'screening-plan-place-actions';
    const mapToggle = document.createElement('button');
    mapToggle.type = 'button';
    mapToggle.className = 'admin-button secondary';
    mapToggle.innerHTML = '<span class="material-icons notranslate" translate="no" aria-hidden="true">map</span>地圖選點';
    const locate = document.createElement('button');
    locate.type = 'button';
    locate.className = 'admin-button secondary';
    locate.innerHTML = '<span class="material-icons notranslate" translate="no" aria-hidden="true">my_location</span>目前位置';
    actions.append(mapToggle, locate);

    const status = document.createElement('p');
    status.className = 'admin-muted';
    status.setAttribute('role', 'status');
    status.hidden = true;
    const mapBox = document.createElement('div');
    mapBox.className = 'screening-plan-rule-map screening-plan-place-map';
    mapBox.hidden = true;
    const canvas = document.createElement('div');
    canvas.className = 'screening-plan-rule-map-canvas';
    canvas.setAttribute('role', 'application');
    canvas.setAttribute('aria-label', mapLabel);
    mapBox.append(canvas);
    element.append(controls, actions, status, mapBox);

    const notify = () => element.dispatchEvent(new Event('change', { bubbles: true }));
    const say = message => {
      status.textContent = message;
      status.hidden = !message;
    };
    const closeOptions = () => {
      options.hidden = true;
      options.replaceChildren();
      input.setAttribute('aria-expanded', 'false');
    };
    const showOptions = places => {
      options.replaceChildren();
      places.forEach(place => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'screening-plan-place-option';
        button.setAttribute('role', 'option');
        const shown = place.name && place.name !== place.label ? place.name : root.AdminPlaceSearch?.shortLabel?.(place.label) || place.label;
        button.textContent = shown;
        button.title = place.label;
        if (shown !== place.label) {
          const detail = document.createElement('small');
          detail.textContent = place.label;
          button.append(document.createElement('br'), detail);
        }
        button.addEventListener('pointerdown', event => event.preventDefault());
        button.addEventListener('click', () => setPlace(place));
        options.append(button);
      });
      options.hidden = !places.length;
      input.setAttribute('aria-expanded', String(places.length > 0));
    };
    const matchingLocal = () => {
      const query = normalize(input.value);
      return localPlaces.filter(place => validCoordinates(place.coordinates) && (!query
        || [place.name, place.label, ...(place.aliases || [])].some(item => normalize(item).includes(query))));
    };

    const ensureMap = async () => {
      if (!root.L) {
        say('地圖載入中…');
        try {
          await root.AdminLazy.ensure('leaflet');
        } catch {
          say('Leaflet 地圖無法載入，仍可直接輸入地點後儲存。');
          return false;
        }
        if (!element.isConnected) return false;
      }
      mapBox.hidden = false;
      mapToggle.setAttribute('aria-expanded', 'true');
      if (!state.map) {
        const center = state.coordinates ? [state.coordinates[1], state.coordinates[0]] : DEFAULT_CENTER;
        state.map = root.L.map(canvas, { scrollWheelZoom: false }).setView(center, state.coordinates ? 16 : 13);
        root.L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
          maxZoom: 19,
          attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
        }).addTo(state.map);
        state.map.on('click', event => chooseMapPoint(event.latlng.lat, event.latlng.lng));
        if (state.coordinates) placeMarker(state.coordinates[1], state.coordinates[0]);
      }
      root.requestAnimationFrame(() => state.map?.invalidateSize());
      return true;
    };
    function placeMarker(latitude, longitude) {
      if (!state.marker) {
        state.marker = root.L.marker([latitude, longitude], { draggable: true }).addTo(state.map);
        state.marker.on('dragend', () => {
          const point = state.marker.getLatLng();
          chooseMapPoint(point.lat, point.lng);
        });
      } else state.marker.setLatLng([latitude, longitude]);
    }
    const moveMarker = async (latitude, longitude) => {
      if (!await ensureMap()) return;
      state.map.setView([latitude, longitude], 16);
      placeMarker(latitude, longitude);
    };
    function setPlace(place) {
      state.revision += 1;
      state.search?.abort();
      state.reverse?.abort();
      state.coordinates = place.coordinates.map(Number);
      input.value = place.label;
      closeOptions();
      moveMarker(state.coordinates[1], state.coordinates[0]);
      say(`已選位置：${place.label}`);
      notify();
    }
    async function chooseMapPoint(latitude, longitude) {
      state.revision += 1;
      const revision = state.revision;
      state.search?.abort();
      state.reverse?.abort();
      moveMarker(latitude, longitude);
      state.coordinates = [longitude, latitude];
      const coordinateLabel = `${latitude.toFixed(5)}, ${longitude.toFixed(5)}`;
      input.value = coordinateLabel;
      say('已標記位置，正在查詢地址…');
      notify();
      const request = new AbortController();
      state.reverse = request;
      try {
        const [feature] = await root.AdminPlaceSearch.reverse(latitude, longitude, { signal: request.signal });
        if (revision !== state.revision) return;
        const label = feature && root.AdminPlaceSearch.label(feature);
        if (label) {
          input.value = label;
          say(`已選位置：${label}`);
        } else say(`已標記座標：${coordinateLabel}`);
        notify();
      } catch {
        if (revision === state.revision) say(`地址查詢未完成，已保留座標：${coordinateLabel}`);
      }
    }
    async function searchPlace() {
      const query = input.value.trim();
      if (!query) {
        say('請先輸入地點名稱或地址。');
        input.focus();
        return;
      }
      state.search?.abort();
      closeOptions();
      const request = new AbortController();
      state.search = request;
      searchButton.disabled = true;
      say('正在搜尋地點…');
      const local = matchingLocal();
      try {
        const features = await root.AdminPlaceSearch.search(query, { signal: request.signal });
        if (state.search !== request || request.signal.aborted) return;
        const remote = features.map(feature => ({
          name: feature.properties?.name || query,
          label: root.AdminPlaceSearch.label(feature) || query,
          coordinates: feature.geometry?.coordinates
        })).filter(place => validCoordinates(place.coordinates));
        const places = [...local, ...remote].filter((place, index, all) =>
          all.findIndex(other => other.label === place.label) === index);
        ensureMap();
        showOptions(places);
        say(places.length ? `找到 ${places.length} 個地點，請選擇結果或在地圖上點選。` : '找不到搜尋結果，可直接在地圖上點選位置。');
      } catch {
        if (state.search === request && !request.signal.aborted) {
          ensureMap();
          showOptions(local);
          say('線上搜尋暫時無法使用，可選擇常用地點或在地圖上點選位置。');
        }
      } finally {
        if (state.search === request) searchButton.disabled = false;
      }
    }

    input.addEventListener('focus', () => showOptions(matchingLocal()));
    input.addEventListener('input', () => {
      state.revision += 1;
      state.search?.abort();
      state.reverse?.abort();
      // 手動改文字後原座標不再可信，需重新選點才會保留座標。
      state.coordinates = null;
      showOptions(matchingLocal());
    });
    input.addEventListener('keydown', event => {
      if (event.key === 'Enter') {
        event.preventDefault();
        searchPlace();
      } else if (event.key === 'Escape') closeOptions();
    });
    input.addEventListener('blur', () => root.setTimeout(closeOptions, 150));
    searchButton.addEventListener('click', searchPlace);
    mapToggle.addEventListener('click', () => {
      if (mapBox.hidden) ensureMap();
      else {
        mapBox.hidden = true;
        mapToggle.setAttribute('aria-expanded', 'false');
      }
    });
    locate.addEventListener('click', () => {
      const revision = ++state.revision;
      if (!navigator.geolocation) {
        say('此瀏覽器不支援目前位置定位。');
        return;
      }
      say('正在取得目前位置…');
      navigator.geolocation.getCurrentPosition(
        position => {
          if (revision === state.revision) chooseMapPoint(position.coords.latitude, position.coords.longitude);
        },
        () => {
          if (revision === state.revision) say('無法取得目前位置；請確認瀏覽器定位權限，或在地圖上選點。');
        },
        { timeout: 10000 }
      );
    });

    element.setPlace = (nextValue, nextCoordinates) => {
      state.revision += 1;
      state.search?.abort();
      state.reverse?.abort();
      state.coordinates = validCoordinates(nextCoordinates) ? nextCoordinates.map(Number) : null;
      input.value = nextValue || '';
      closeOptions();
      if (state.coordinates && state.map) moveMarker(state.coordinates[1], state.coordinates[0]);
      else if (!state.coordinates && state.marker) {
        state.marker.remove();
        state.marker = null;
      }
      say(state.coordinates ? '已有定位座標，可展開地圖調整位置。' : '');
    };
    element.getValue = () => input.value.trim();
    element.getCoordinates = () => state.coordinates;
    if (state.coordinates) say('已有定位座標，可展開地圖調整位置。');
    return element;
  }

  root.AdminPlacePicker = { create, validCoordinates };
})(window);
