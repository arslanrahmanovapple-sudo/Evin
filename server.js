const express=require('express'),http=require('http'),{WebSocketServer}=require('ws');
const app=express();app.get('/',(q,r)=>r.sendFile(__dirname+'/index.html'));
const srv=http.createServer(app);
const wss=new WebSocketServer({server:srv,path:'/ws'});
const rooms=new Map();let n=0;
wss.on('connection',(ws,req)=>{
  const room=(new URL(req.url,'http://x').searchParams.get('room')||'').toLowerCase().replace(/[^a-z0-9]/g,'').slice(0,12);
  if(!room){ws.close();return}
  let set=rooms.get(room);if(!set){set=new Map();rooms.set(room,set)}
  if(set.size>=2){ws.send(JSON.stringify({type:'full'}));ws.close();return}
  const id='p'+(++n).toString(36)+Math.random().toString(36).slice(2,5);
  set.set(id,ws);
  const bc=()=>{const ids=[...set.keys()];set.forEach((w,i)=>w.readyState===1&&w.send(JSON.stringify({type:'peers',me:i,peers:ids})))};
  bc();
  ws.on('message',raw=>{
    if(raw.length>20000)return;let m;try{m=JSON.parse(raw)}catch{return}
    if(typeof m.topic!=='string')return;
    set.forEach((w,i)=>{if(i!==id&&w.readyState===1)w.send(JSON.stringify({topic:m.topic,data:m.data,from:id}))});
  });
  ws.on('close',()=>{set.delete(id);if(!set.size)rooms.delete(room);else bc()});
});
setInterval(()=>wss.clients.forEach(w=>w.ping()),25000);
srv.listen(process.env.PORT||3000,()=>console.log('EVIN hazır'));
