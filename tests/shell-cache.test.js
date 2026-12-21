import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const source=filename=>readFileSync(new URL('../frontend/'+filename,import.meta.url),'utf8');
const worker=source('sw.js');

test('HTML and all static imports have matching versioned shell entries',()=>{
  const entry=source('index.html').match(/src="(app\.js\?v=[^"]+)"/)[1];
  assert.ok(worker.includes("'/"+entry+"'"));
  for(const [,file] of worker.matchAll(/'\/([\w-]+\.js)\?v=/g)){
    for(const [,path] of source(file).matchAll(/from ['"]\.(\/[^'"]+)['"]/g)){
      assert.ok(worker.includes("'"+path+"'"),file+' imports '+path);
    }
  }
});
test('online scripts replace stale cache while offline and failed requests use the last working copy',async()=>{
  const events={};
  const origin='https://example.test';
  let cached='old',mode='online';
  const cache={match:async()=>new Response(cached),put:async(_,response)=>{cached=await response.text()}};
  vm.runInNewContext(worker,{URL,Response,self:{location:{origin},addEventListener:(key,handler)=>{events[key]=handler}},
    caches:{open:async()=>cache},fetch:async()=>{
      if(mode==='offline')throw Error();
      return new Response('new',{status:mode==='online'?200:503,headers:{'content-type':'text/javascript'}});
    }});
  const load=async()=>{
    let answer;
    events.fetch({request:{method:'GET',url:origin+'/app.js',destination:'script'},respondWith:p=>{answer=p}});
    return (await answer).text();
  };
  assert.equal(await load(),'new');
  assert.equal(cached,'new');
  mode='offline';
  assert.equal(await load(),'new');
  mode='unavailable';
  assert.equal(await load(),'new');
});
