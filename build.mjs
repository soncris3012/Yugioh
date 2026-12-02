import {mkdir,copyFile,writeFile,access,readFile,readdir} from 'node:fs/promises';
import {build as esbuild} from 'esbuild';
import {MONSTERS,SPELLS} from './duel-core.js';

await mkdir('dist/cards',{recursive:true});
await mkdir('dist/shared',{recursive:true});
await mkdir('dist/transports',{recursive:true});
await mkdir('dist/services',{recursive:true});
await mkdir('dist/ui',{recursive:true});
await mkdir('dist/vendor',{recursive:true});

for(const f of [
  'index.html','src.js','engine.js','duel-core.js','duel-app.js','deck.js','catalog.js',
  'catalog-data.json','preset-decks.json','style.css','duel.css',
  'card-back.svg','card-back.webp','hero-duelist.webp','avatar-hero.webp','avatar-rival.webp',
  'shared/contracts.js','shared/types.d.ts',
  'transports/game-transport.js','transports/local-bot-adapter.js','transports/online-socket-adapter.js','transports/supabase-pvp-adapter.js',
  'services/config.js','services/supabase-client.js','ui/pvp-modals.js'
]) await copyFile(f,`dist/${f}`);
await copyFile('46986414.jpg','dist/46986414.jpg');

// Bundle pinned browser ESM dependencies locally so production never relies on unpinned CDNs
await Promise.all([
  esbuild({
    entryPoints:['@supabase/supabase-js'],
    outfile:'dist/vendor/supabase-js.js',
    bundle:true,
    format:'esm',
    platform:'browser',
    minify:true
  }),
  esbuild({
    entryPoints:['socket.io-client'],
    outfile:'dist/vendor/socket.io-client.js',
    bundle:true,
    format:'esm',
    platform:'browser',
    minify:true
  })
]);

// Optional build-time public runtime config (only public keys/URLs; never secret/service_role keys)
let runtimeConfig={};
try{runtimeConfig=JSON.parse(await readFile('runtime-config.json','utf8'));}catch{}
const mergedConfig={
  supabaseUrl:process.env.SUPABASE_URL||runtimeConfig.supabaseUrl||'',
  supabaseKey:process.env.SUPABASE_PUBLISHABLE_KEY||process.env.SUPABASE_ANON_KEY||runtimeConfig.supabaseKey||'',
  pvpServerUrl:process.env.PVP_SERVER_URL||runtimeConfig.pvpServerUrl||''
};
await writeFile('dist/runtime-config.json',JSON.stringify(mergedConfig));

const ids=[...new Set([...MONSTERS,...Object.keys(SPELLS).map(Number)])];
async function get(url){for(let i=0;i<3;i++){try{const r=await fetch(url,{signal:AbortSignal.timeout(45000)});if(!r.ok)throw Error(`${r.status} ${url}`);return r}catch(e){if(String(e).startsWith('Error: 404 ')||i===2)throw e;await new Promise(resolve=>setTimeout(resolve,1500))}}}
let data;try{await access('cards-data.json');data=JSON.parse(await readFile('cards-data.json','utf8'))}catch{data=(await (await get(`https://db.ygoprodeck.com/api/v7/cardinfo.php?id=${ids.join(',')}`)).json()).data}
const catalog=JSON.parse(await readFile('catalog-data.json','utf8'));
const catMap=new Map(catalog.map(c=>[c.id,c]));
let presetFocus=[];
try{const presets=JSON.parse(await readFile('preset-decks.json','utf8'));presetFocus=presets.map(p=>p.focusId).filter(Boolean);}catch{}
for(const fid of [...ids,...presetFocus]){if(!data.find(c=>c.id===fid)&&catMap.has(fid))data.push({...catMap.get(fid),card_images:[{image_url:`https://images.ygoprodeck.com/images/cards_small/${fid}.jpg`}]});}
for(const id of ids)if(!data.find(c=>c.id===id))throw Error(`Missing starter card ${id}`);
const available=[];
for(let i=0;i<data.length;i+=10){
  const batch=await Promise.all(data.slice(i,i+10).map(async c=>{
    const out=`dist/cards/${c.id}.jpg`;
    try{
      await access(out);
      return c;
    }catch{}
    try{
      const url=c.card_images?.[0]?.image_url||`https://images.ygoprodeck.com/images/cards_small/${c.id}.jpg`;
      const r=await get(url);
      await writeFile(out,new Uint8Array(await r.arrayBuffer()));
      return c;
    }catch(e){
      if(String(e).startsWith('Error: 404 ')){console.warn(`Artwork unavailable for ${c.id}: ${c.name}`);return null;}
      throw e;
    }
  }));
  available.push(...batch.filter(Boolean));
}
for(const id of ids)if(!available.find(c=>c.id===id))throw Error(`Missing starter artwork ${id}`);
if(available.length<200)throw Error(`Only ${available.length} cards have real artwork; expected at least 200`);
await writeFile('dist/cards-data.json',JSON.stringify(available));
const localFiles=(await readdir('dist/cards')).filter(f=>f.endsWith('.jpg')).map(f=>Number(f.replace('.jpg',''))).filter(Boolean);
await writeFile('dist/cards-manifest.json',JSON.stringify(localFiles));
console.log(`Built duel with ${catalog.length} catalog cards (${localFiles.length} self-hosted artworks, ${presetFocus.length} preset focus cards).`);
