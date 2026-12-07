(() => {
  if (window.parent === window) return;
  const listeners = new Map();
  const call = (event) => (listeners.get(event) || []).slice().forEach(fn => { try { fn(event.detail); } catch (error) { console.error(error); } });
  const api = {
    player: null,
    room: null,
    players: [],
    on(event, fn) { if (typeof fn !== 'function') return () => {}; const list=listeners.get(event)||[]; list.push(fn); listeners.set(event,list); return () => listeners.set(event,(listeners.get(event)||[]).filter(item=>item!==fn)); },
    send(event, payload) { if (typeof event !== 'string' || event.length > 40) return; parent.postMessage({boblox:'v1',kind:'send',event,payload}, '*'); },
    chat(text) { parent.postMessage({boblox:'v1',kind:'chat',text:String(text||'').slice(0,200)}, '*'); }
  };
  window.Boblox = api;
  window.addEventListener('message', event => {
    if (event.source !== parent || !event.data || event.data.boblox !== 'v1') return;
    const data=event.data;
    if (data.kind==='init') { api.player=data.player||null; api.room=data.room||null; api.players=data.players||[]; call({type:'ready',player:api.player,room:api.room,players:api.players}); }
    if (data.kind==='players') { api.players=data.players||[]; call({type:'players',players:api.players}); }
    if (data.kind==='event') call({type:data.event,player:data.player,payload:data.payload});
  });
  parent.postMessage({boblox:'v1',kind:'ready'}, '*');
})();
