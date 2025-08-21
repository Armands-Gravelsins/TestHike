// MapLibre Hiking Quiz app (mobile-first)
(() => {
  const K = {
    storage: 'hiking.quiz.v3',
    trigger: 50, // meters
  };
  const DEV = new URLSearchParams(location.search).get('dev')==='1' || localStorage.getItem('devMode')==='1';

  // helpers
  const $ = (id) => document.getElementById(id);
  function toast(msg, ms=3000){ const t=document.createElement('div'); t.className='toast'; t.textContent=msg; document.body.appendChild(t); setTimeout(()=>t.remove(),ms); }

  // load configs
  async function fetchJSON(path){
    const res = await fetch(path, {cache:'no-store'});
    if (!res.ok) throw new Error(path+' HTTP '+res.status);
    return await res.json();
  }
  let PAGES, ROUTES, THEME;
  async function loadConfigs(){
    [PAGES, ROUTES, THEME] = await Promise.all([
      fetchJSON('pages.json'),
      fetchJSON('routes.json').then(d=>d.routes||d), // allow array or {routes:[]}
      fetchJSON('theme.json')
    ]);
  }

  // theme
  function applyTheme(){
    if (THEME?.colors){
      for (const [k,v] of Object.entries(THEME.colors)) document.documentElement.style.setProperty('--'+k, v);
    }
  }

  // persistence
  const loadState = () => { try { return JSON.parse(localStorage.getItem(K.storage)) || { routes:{} }; } catch { return { routes:{} }; } };
  const saveState = (s) => localStorage.setItem(K.storage, JSON.stringify(s));

  // build home
  function buildHome(){
    const h = PAGES.home || {};
    $('#home-title').textContent = h.title || 'Hiking Quiz';
    $('#home-subtitle').textContent = h.subtitle || 'Explore routes and answer on-site questions.';

    const hero = $('#home-hero');
    if (h.background) hero.style.background = `url('${h.background}') center/cover no-repeat`;

    const logos = $('#home-logos'); logos.innerHTML='';
    (h.logos||[]).forEach(l=>{ const img=document.createElement('img'); img.src=l.src; img.alt=l.alt||''; logos.appendChild(img); });

    const btns = $('#home-buttons'); btns.innerHTML='';
    (h.buttons||[]).forEach(b=>{
      const el = document.createElement('button');
      el.className = 'route-btn';
      el.textContent = b.label || 'Open';
      if (b.type==='route' && b.routeId){
        el.onclick = () => openRoute(b.routeId);
      } else if (b.type==='results'){
        el.onclick = () => { renderResults(); $('#dlg-results').showModal(); };
      }
      btns.appendChild(el);
    });

    const sections = $('#home-sections'); sections.innerHTML='';
    (h.sections||[]).forEach(s=>{
      if (s.type==='text'){
        const card=document.createElement('div'); card.className='card';
        if (s.title){ const h4=document.createElement('h4'); h4.textContent=s.title; card.appendChild(h4); }
        const p=document.createElement('p'); p.textContent=s.body||''; card.appendChild(p);
        sections.appendChild(card);
      }
    });

    $('#btn-open-results').onclick = () => { renderResults(); $('#dlg-results').showModal(); };
  }

  function renderResults(){
    const wrap = $('#results-container'); wrap.innerHTML='';
    const state = loadState();
    (Array.isArray(ROUTES)?ROUTES:ROUTES.routes).forEach(r => {
      const rs = state.routes[r.id] || {answered:0,correct:0};
      const total = (r.checkpoints||[]).length;
      const card = document.createElement('div'); card.className='card';
      card.innerHTML = `<strong>${r.title}</strong><br>${rs.answered||0}/${total} answered • ${rs.correct||0} correct`;
      wrap.appendChild(card);
    });
  }

  // routing
  function show(el){ document.querySelectorAll('.view').forEach(v=>v.classList.remove('active')); el.classList.add('active'); }

  // map state
  let map, currentRoute, currentState, markers=[], userMarker, userEl, lastLngLat, followMe=false, headingDeg=0, watchId=null;

  $('#btn-back').onclick = () => { if (map){ map.remove(); map=null; } show($('#view-home')); };
  $('#btn-center').onclick = () => { if (map && lastLngLat) map.easeTo({center:lastLngLat, duration:250}); };
  $('#btn-rotate-reset').onclick = () => map && map.rotateTo(0,{duration:250});
  $('#btn-enable-compass').onclick = () => enableCompass(true);
  $('#chk-follow').onchange = (e) => { followMe = !!e.target.checked; if (followMe && lastLngLat) map.easeTo({center:lastLngLat, duration:250}); };
  $('#btn-finish-to-home').onclick = () => { renderResults(); $('#dlg-results').showModal(); };

  function openRoute(routeId){
    const list = Array.isArray(ROUTES) ? ROUTES : ROUTES.routes;
    currentRoute = list.find(r=>r.id===routeId);
    if (!currentRoute){ toast('Route not found'); return; }
    $('#route-title').textContent = currentRoute.title || 'Route';
    show($('#view-map'));
    initMap();
  }

  function initMap(){
    if (map) { map.remove(); map=null; }
    const state = loadState();
    currentState = state.routes[currentRoute.id] || { answered:0, correct:0, visited:{}, answers:{} };

    map = new maplibregl.Map({
      container: 'map',
      style: `https://api.maptiler.com/maps/outdoor/style.json?key=${window.MAPTILER_KEY}`,
      center: currentRoute.center,
      zoom: currentRoute.zoom || 15,
      dragRotate: true,
      touchPitch: true,
    });
    map.addControl(new maplibregl.NavigationControl({showCompass:true}), 'top-right');

    map.on('load', () => {
      // route line
      if (currentRoute.line?.coordinates?.length){
        map.addSource('route-line', { type:'geojson', data: { type:'Feature', geometry:{ type:'LineString', coordinates: currentRoute.line.coordinates }}});
        map.addLayer({ id:'route-line', type:'line', source:'route-line', paint:{ 'line-color':'#c8a46a', 'line-width':4, 'line-dasharray':[2,2] }});
      }

      // user marker
      userEl = document.createElement('div'); userEl.className='user-arrow'; userEl.innerHTML = '<svg viewBox="0 0 24 24" width="28" height="28"><path d="M12 2l5 18-5-3-5 3 5-18z"/></svg>';
      userMarker = new maplibregl.Marker({ element: userEl }).setLngLat(currentRoute.center).addTo(map);

      // checkpoints
      markers = [];
      (currentRoute.checkpoints||[]).forEach(cp => {
        const el = document.createElement('div'); el.className='cp';
        el.style.background = currentState.visited?.[cp.id] ? 'var(--success)' : 'var(--danger)';
        const m = new maplibregl.Marker({ element: el }).setLngLat([cp.lng, cp.lat]).addTo(map);
        el.addEventListener('click', () => openMarkerPopup(cp));
        markers.push({ id:cp.id, el, marker:m, cp });
      });

      // fit to route/markers initially
      fitToRoute();

      if (DEV) attachDevTools(); else startGPS();
      enableCompass(false);
    });
  }

  function fitToRoute(){
    const coords = (currentRoute.line?.coordinates||[]).concat((currentRoute.checkpoints||[]).map(c=>[c.lng,c.lat]));
    if (!coords.length) return;
    let minX=Infinity,minY=Infinity,maxX=-Infinity,maxY=-Infinity;
    coords.forEach(([x,y])=>{ if(x<minX)minX=x; if(y<minY)minY=y; if(x>maxX)maxX=x; if(y>maxY)maxY=y; });
    map.fitBounds([[minX,minY],[maxX,maxY]], { padding: 60, duration: 500 });
  }

  function openMarkerPopup(cp){
    const within = lastLngLat ? (distanceMeters(lastLngLat[1], lastLngLat[0], cp.lat, cp.lng) <= K.trigger) : false;
    $('#mk-name').textContent = cp.name || cp.id;

    const answeredIdx = currentState.answers?.[cp.id];
    const correctIdx = cp.answer;
    let html = '';
    if (answeredIdx === undefined){
      html = `<p>Visit this point (≤ ${K.trigger} m) to see the question and try to answer it correctly.</p>`;
    } else {
      const chosen = cp.choices?.[answeredIdx];
      const correct = cp.choices?.[correctIdx];
      html = `<div class="card"><div><strong>Question:</strong> ${cp.q}</div><div><strong>Correct answer:</strong> ${correct}</div><div><strong>Your answer:</strong> ${chosen}</div><div class="muted">You have already answered this question.</div></div>`;
    }
    $('#mk-body').innerHTML = html;

    const btn = $('#btn-open-question');
    btn.disabled = !within || answeredIdx !== undefined;
    btn.classList.toggle('disabled', btn.disabled);
    btn.onclick = () => { $('#dlg-marker').close(); showQuestion(cp); };
    $('#dlg-marker').showModal();
  }

  function showQuestion(cp){
    if (!lastLngLat){ toast('No location yet.'); return; }
    const d = distanceMeters(lastLngLat[1], lastLngLat[0], cp.lat, cp.lng);
    if (d > K.trigger){ toast(`Move closer (within ${K.trigger} m).`); return; }
    $('#q-title').textContent = cp.q || 'Question';
    const opts = $('#q-options'); opts.innerHTML='';
    (cp.choices||[]).forEach((choice, idx) => {
      const b = document.createElement('button'); b.textContent = choice; b.onclick = () => recordAnswer(cp, idx); opts.appendChild(b);
    });
    $('#dlg-question').showModal();
  }

  function recordAnswer(cp, idx){
    $('#dlg-question').close();
    const state = loadState();
    const rs = state.routes[currentRoute.id] || { answered:0, correct:0, visited:{}, answers:{} };
    if (rs.answers[cp.id] === undefined){
      rs.answered += 1; if (idx === cp.answer) rs.correct += 1;
    }
    rs.answers[cp.id] = idx; rs.visited[cp.id] = true;
    state.routes[currentRoute.id] = rs; saveState(state); currentState = rs;

    const mk = markers.find(m=>m.id===cp.id); if (mk) mk.el.style.background = 'var(--success)';
    if (rs.answered === (currentRoute.checkpoints||[]).length) $('#finish-banner').classList.remove('hidden');
  }

  function startGPS(){
    if (!('geolocation' in navigator)) { toast('Geolocation not supported'); return; }
    if (watchId) navigator.geolocation.clearWatch(watchId);
    watchId = navigator.geolocation.watchPosition(pos => {
      const { longitude:lng, latitude:lat, accuracy } = pos.coords;
      lastLngLat = [lng, lat];
      if (userMarker) userMarker.setLngLat(lastLngLat);
      if (followMe) map && map.easeTo({ center:lastLngLat, duration:250 });
      checkTriggers(lat, lng, accuracy);
    }, err => { toast(`GPS error: ${err.message||err.code}`); }, { enableHighAccuracy:true, maximumAge:0, timeout:10000 });
  }

  function enableCompass(request=true){
    function attach(){ window.addEventListener('deviceorientation', (e)=>{ if (typeof e.alpha==='number'){ headingDeg = 360 - e.alpha; if (userEl) userEl.style.transform = `rotate(${headingDeg}deg)`; } }, {passive:true}); $('#btn-enable-compass').classList.add('hidden'); }
    if (request && typeof DeviceOrientationEvent!=='undefined' && typeof DeviceOrientationEvent.requestPermission==='function'){
      DeviceOrientationEvent.requestPermission().then(s=>{ if (s==='granted') attach(); else toast('Compass permission denied'); }).catch(()=>toast('Compass permission failed'));
    } else attach();
  }

  function checkTriggers(lat, lng, accuracy){
    const radius = accuracy>100 ? 120 : (accuracy>60 ? 80 : K.trigger);
    (currentRoute.checkpoints||[]).forEach(cp => {
      if (currentState.answers?.[cp.id] !== undefined) return;
      const d = distanceMeters(lat, lng, cp.lat, cp.lng);
      if (d <= radius) showQuestion(cp);
    });
  }

  function distanceMeters(lat1, lon1, lat2, lon2){
    const R=6371e3, toRad=Math.PI/180;
    const dLat=(lat2-lat1)*toRad, dLon=(lon2-lon1)*toRad;
    const a=Math.sin(dLat/2)**2 + Math.cos(lat1*toRad)*Math.cos(lat2*toRad)*Math.sin(dLon/2)**2;
    return 2*R*Math.atan2(Math.sqrt(a),Math.sqrt(1-a));
  }

  function attachDevTools(){
    const badge = document.createElement('div'); badge.textContent='DEV MODE (tap map to move)'; Object.assign(badge.style,{position:'fixed',top:'8px',right:'8px',background:'#f59e0b',color:'#000',padding:'4px 8px',borderRadius:'8px',zIndex:20,fontSize:'12px',fontWeight:'700'}); document.body.appendChild(badge);
    map.on('click', (e)=>{ const {lng,lat}=e.lngLat; lastLngLat=[lng,lat]; if(userMarker) userMarker.setLngLat(lastLngLat); checkTriggers(lat,lng, K.trigger); });
  }

  // boot
  (async function boot(){
    try {
      await loadConfigs();
      applyTheme();
      buildHome();
      toast('Ready');
    } catch (e) {
      console.error(e);
      toast('Boot error: '+e.message);
    }
  })();
})();