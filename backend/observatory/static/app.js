'use strict';
const $ = id => document.getElementById(id);
const endpoint = '/api/observatory';
const historyKey = 'retention-observatory-studies-v1';
const int = new Intl.NumberFormat('fr-FR');
const percent = n => n === null ? '—' : `${n.toLocaleString('fr-FR',{maximumFractionDigits:2})} %`;
let active = null, timer = null, result = null, online = false, generation = 0;
function el(tag, text, cls){const n=document.createElement(tag); if(text!==undefined)n.textContent=text;if(cls)n.className=cls;return n;}
async function request(path, options){const res=await fetch(path,{...options,cache:'no-store'});const body=await res.json();if(!res.ok)throw Object.assign(Error(typeof body.detail==='string'?body.detail:'Requête impossible : vérifiez les paramètres.'),{status:res.status});return body;}
function updatePeriod() {
  const period = $('period').value;
  const dates = period !== 'month' && period !== 'selected_months';
  $('dates').hidden = !dates;
  $('month-wrap').hidden = period !== 'month';
  $('month').required = period === 'month';
  $('selected-months-wrap').hidden = period !== 'selected_months';
  $('selected-months').required = period === 'selected_months';
  $('start').required = dates;
  $('end').required = dates && period !== 'day';
  $('end-wrap').hidden = period === 'day';
}

function selectedMonths(value) {
  const entries = value.trim().split(/[,;\s]+/);
  const months = entries.map((entry) => {
    const match = /^(0[1-9]|1[0-2])\/(\d{4})$/.exec(entry);
    if (!match) throw Error('Saisissez les mois au format MM/AAAA, par exemple 09/2023, 03/2024.');
    return `${match[2]}-${match[1]}-01`;
  });
  const unique = [...new Set(months)].sort();
  if (unique.length > 12) throw Error('Choisissez au maximum 12 mois par étude.');
  return unique;
}
function ymd(d){return d.toISOString().slice(0,10);}
function previousMonth(){const d=new Date();d.setUTCDate(1);d.setUTCMonth(d.getUTCMonth()-8);return d.toISOString().slice(0,7);}
const defaultMonth=previousMonth();$('month').value=defaultMonth;$('start').value=defaultMonth+'-01';$('end').value=ymd(new Date(Date.UTC(+defaultMonth.slice(0,4),+defaultMonth.slice(5,7),0)));
$('period').addEventListener('change',updatePeriod);updatePeriod();$('scope').addEventListener('change',()=>{$('projects-wrap').hidden=$('scope').value!=='selected';});
for(const b of document.querySelectorAll('[data-window]'))b.addEventListener('click',()=>{const [a,z]=b.dataset.window.split(',');$('day-start').value=a;$('day-end').value=z;});
async function service(){try{const s=await request(endpoint+'/status');online=s.online;}catch{online=false;}$('dot').className='dot '+(online?'online':'offline');$('service-status').textContent=online?'Moteur SQL disponible':'Moteur SQL hors ligne';$('launch').disabled=!online;}
async function catalog(){try{const data=await request('/api/projects');const sorted=data.filter(x=>!x.closed).sort((a,b)=>a.id.localeCompare(b.id));$('origin').replaceChildren();for(const p of sorted){const option=el('option',`${p.label} — ${p.id}`);option.value=p.id;$('origin').append(option);const code=el('option');code.value=p.id;$('project-codes').append(code);}$('origin').value='frwiki';}catch{ /* FR remains available as a fallback. */ }}
function getHistory(){try{return JSON.parse(localStorage.getItem(historyKey)||'[]').filter(x=>/^[a-f0-9]{32}$/.test(x.id));}catch{return [];}}
function remember(j){try{const h=getHistory().filter(x=>x.id!==j.id);h.unshift({id:j.id,title:`${j.study.origin} · ${j.study.split==='selected_months'?`${j.study.months.length} mois choisis`:`${j.study.start} → ${j.study.end}`} · J+${j.study.day_start}–${j.study.day_end}`,status:j.status});localStorage.setItem(historyKey,JSON.stringify(h.slice(0,20)));}catch{}renderHistory();}
function renderHistory(){const box=$('history');box.replaceChildren();const h=getHistory();if(!h.length)box.append(el('p','Aucune étude enregistrée.','hint'));for(const x of h){const row=el('div',undefined,'history-item');const title=el('div');title.append(el('div',x.title),el('small',x.status));const button=el('button','Ouvrir');button.type='button';button.addEventListener('click',()=>selectJob(x.id));row.append(title,button);box.append(row);}}
$('clear-history').addEventListener('click',()=>{try{localStorage.removeItem(historyKey);}catch{}renderHistory();});
function selectJob(id){if(!/^[a-f0-9]{32}$/.test(id))return;active=id;generation++;clearTimeout(timer);const url=new URL(location.href);url.searchParams.set('study',id);history.replaceState(null,'',url);$('results-panel').hidden=true;$('progress-empty').hidden=true;$('progress-content').hidden=false;$('error').textContent='';$('job-state').textContent='Chargement…';poll(generation);}
$('study').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('error').textContent = '';
  $('launch').disabled = true;
  try {
    const period = $('period').value;
    let start = $('start').value;
    let end = $('end').value;
    if (period === 'day') end = start;
    if (period === 'month') {
      const month = $('month').value;
      start = `${month}-01`;
      end = ymd(new Date(Date.UTC(+month.slice(0, 4), +month.slice(5, 7), 0)));
    }
    const scope = $('scope').value;
    const body = {
      origin: $('origin').value,
      ...(period === 'selected_months' ? { months: selectedMonths($('selected-months').value) } : { start, end }),
      split: period === 'compare' ? 'month' : period === 'selected_months' ? 'selected_months' : 'single',
      timezone: $('timezone').value,
      day_start: +$('day-start').value,
      day_end: +$('day-end').value,
      scope,
      projects: scope === 'selected' ? $('projects').value.split(/[,;\s]+/).filter(Boolean) : [],
      deleted: $('deleted').checked,
      exclude_bots: $('bots').checked,
      include_created_by_others: $('others').checked,
    };
    if ((period !== 'selected_months' && end < start) || body.day_end < body.day_start) {
      throw Error('La fin doit être égale ou postérieure au début.');
    }
    const job = await request(endpoint + '/studies', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    remember(job);
    selectJob(job.id);
  } catch (error) {
    $('error').textContent = error.message;
  } finally {
    $('launch').disabled = !online;
  }
});
async function poll(g){const id=active;try{const j=await request(endpoint+'/studies/'+id);if(g!==generation)return;remember(j);const status={queued:'En attente',running:'Calcul en cours',done:'Étude terminée',error:'Calcul interrompu',interrupted:'Calcul interrompu'};$('job-state').textContent=status[j.status]||j.status;const p=j.progress||{};$('phase').textContent=[p.phase,p.cohort?`Cohorte ${p.cohort}/${p.cohorts}`:'',p.total?`${int.format(p.done)} / ${int.format(p.total)} opérations compte-projet`:'' ].filter(Boolean).join(' · ');if(p.total){$('progress').max=p.total;$('progress').value=p.done;}else if(j.status==='done'){$('progress').max=1;$('progress').value=1;}else $('progress').removeAttribute('value');$('elapsed').textContent=p.elapsed!==undefined?`Temps écoulé : ${Math.floor(p.elapsed/60)} min ${p.elapsed%60} s`:'';if(j.status==='done')showResult(j);else if(j.error)$('error').textContent=j.error;else timer=setTimeout(()=>poll(g),3000);}catch(e){if(g!==generation)return;$('job-state').textContent='Suivi indisponible';$('phase').textContent=e.message;if(e.status!==404)timer=setTimeout(()=>poll(g),10000);}}
function showResult(j){result=j.result;const rows=result.cohorts;const s=result.study;const sum=k=>rows.reduce((a,r)=>a+r[k],0);const n=sum('total'),found=sum('retained'),unknown=sum('unknown'),known=n-unknown;const rate=known?100*found/known:null;$('results-panel').hidden=false;$('result-meta').textContent=`${s.origin} · J+${s.day_start} à J+${s.day_end} · ${s.timezone} · ${s.scope==='all'?'Tous projets':s.scope==='origin'?'Wiki d’origine':s.projects.join(', ')} · ${new Date(result.computed_at).toLocaleString('fr-FR')}`;$('metrics').replaceChildren();for(const [label,value] of [['Taux de rétention observé',percent(rate)],['Comptes revenus sur comptes vérifiés',`${int.format(found)} / ${int.format(known)}`],['Couverture de la cohorte',percent(n?100*known/n:null)]]){const card=el('div',undefined,'metric');card.append(el('span',label),el('strong',value));$('metrics').append(card);}const warn=rows.some(r=>!r.complete);$('result-warning').hidden=!warn;$('result-warning').textContent=warn?`Couverture incomplète. Taux possible : ${percent(n?100*found/n:null)} à ${percent(n?100*(found+unknown)/n:null)} (dans le périmètre des inscriptions détectées).`:'';$('chart').replaceChildren();$('rows').replaceChildren();for(const r of rows){const row=el('div',undefined,'bar-row');const track=el('div',undefined,'bar-track');const fill=el('div',undefined,'bar-fill');fill.style.width=`${Math.max(0,Math.min(100,r.rate||0))}%`;track.append(fill);row.append(el('span',r.start===r.end?r.start:r.start.slice(0,7)),track,el('strong',percent(r.rate)));row.title=`${r.start} → ${r.end} | ${percent(r.lower)}–${percent(r.upper)}`;$('chart').append(row);const tr=el('tr');for(const v of [`${r.start} → ${r.end}`,int.format(r.total),int.format(r.retained),int.format(r.inactive),int.format(r.unknown),percent(r.rate),percent(r.coverage)])tr.append(el('td',v));$('rows').append(tr);}$('source-errors').textContent=[...new Set(rows.flatMap(r=>r.failed_sources))].length?'Sources indisponibles : '+[...new Set(rows.flatMap(r=>r.failed_sources))].join(', '):'Aucun échec de source détecté.';$('csv').href=endpoint+'/studies/'+j.id+'/csv';}
$('json').addEventListener('click',()=>{if(!result)return;const url=URL.createObjectURL(new Blob([JSON.stringify(result,null,2)],{type:'application/json'}));const a=el('a');a.href=url;a.download='wikimedia-retention-observatoire.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);});$('copy-link').addEventListener('click',async()=>{try{await navigator.clipboard.writeText(location.href);$('copy-link').textContent='Lien copié';}catch{$('copy-link').textContent='Copiez l’adresse dans votre navigateur';}});
renderHistory();service();setInterval(service,30000);catalog();const initial=new URLSearchParams(location.search).get('study');if(initial)selectJob(initial);
