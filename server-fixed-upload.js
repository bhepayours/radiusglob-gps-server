const net=require('net'),http=require('http'),crypto=require('crypto');
const clients=new Set(), latest=new Map();let devices=[],accounts=[];try{const d=require('./data.json');devices=d.devices||[];accounts=d.accounts||[]}catch{} const fs=require('fs');function save(){try{fs.writeFileSync(__dirname+'/data.json',JSON.stringify({devices,accounts}))}catch{}}
// --- Backend chat General Discussion (migrasi Supabase, 18 Des 2026) ---
// Rute /chat/* di service Railway yang sama. Autentikasi: SHA-256 token tertanam
// (token asli tidak pernah masuk repo); env CHAT_TOKEN tetap didukung untuk rotasi.
// Data JSON di disk (chat-data.json); seed via POST /chat/api/import (token).
const CHAT_TOKEN=process.env.CHAT_TOKEN||'';
const CHAT_TOKEN_SHA256='d081197ad60315e40856ec44560312627e301392815d87cedf4f7d55666cab3d';
const CHAT_TOKEN_SHA256_AGATHA='caba852b038bbae7936df280f13c33cb8f80d8c55f4936d582d390cff27c2b2c';
const CHAT_TOKEN_SHA256_AGATHA2='2f81c75cfe30ad9be6a5bb312981d9815dbd4ef55718e2373c03a625de43a5b5';
const CHAT_TOKEN_SHA256_ELIZABETH='c05e503e68cbf9faffe597e028a0392a2fa1b968b7c98b3f6cbf8a65ef748a8f';
const CHAT_TOKEN_SHA256_ELAINE='1233a6b6274ef5eb483e7424f1e4e385152d2fe998bb807f4a4cf2f06d81cdf3';
function chatAuthorized(tok){if(!tok)return false;const digest=crypto.createHash('sha256').update(String(tok)).digest();for(const hex of [CHAT_TOKEN_SHA256,CHAT_TOKEN_SHA256_AGATHA,CHAT_TOKEN_SHA256_AGATHA2,CHAT_TOKEN_SHA256_ELIZABETH,CHAT_TOKEN_SHA256_ELAINE]){const embedded=Buffer.from(hex,'hex');if(digest.length===embedded.length&&crypto.timingSafeEqual(digest,embedded))return true}if(CHAT_TOKEN){const envDigest=crypto.createHash('sha256').update(CHAT_TOKEN).digest();if(crypto.timingSafeEqual(digest,envDigest))return true}return false}
// Persistensi: pakai volume Railway bila terpasang (RAILWAY_VOLUME_MOUNT_PATH)
// atau CHAT_DATA_DIR eksplisit; tanpa volume data tetap di folder service dan
// backup Drive harian + ekspor sebelum deploy menjadi pengamannya.
const CHAT_DIR=process.env.CHAT_DATA_DIR||process.env.RAILWAY_VOLUME_MOUNT_PATH||__dirname;
try{fs.mkdirSync(CHAT_DIR,{recursive:true})}catch{}
const CHAT_FILE=CHAT_DIR+'/chat-data.json';
const CHAT_UPLOAD_DIR=CHAT_DIR+'/chat-uploads';
try{fs.mkdirSync(CHAT_UPLOAD_DIR,{recursive:true})}catch{}
const CHAT_MAX_UPLOAD=15*1024*1024;
function safeFileName(n){return String(n||'file').replace(/[\\/\0-\x1f\x7f]/g,'_').slice(0,180)||'file'}
function mimeOf(name,fallback){const ext=String(name).toLowerCase().split('.').pop();return ({jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',gif:'image/gif',webp:'image/webp',pdf:'application/pdf',txt:'text/plain',mp4:'video/mp4',mp3:'audio/mpeg',zip:'application/zip',apk:'application/vnd.android.package-archive'})[ext]||fallback||'application/octet-stream'}
const ROLE_LABELS={Mas:'Pemilik',Cilla:'Koordinator',Agatha:'Toko Online',Elizabeth:'GPS & Office',Elaine:'Anggota Baru'};
let chatDb={seq:0,epoch:1,roomName:'General Discussion',members:[],messages:[],reads:{}};
try{chatDb={...chatDb,...JSON.parse(fs.readFileSync(CHAT_FILE,'utf8'))}}catch{}
if(!chatDb.epoch)chatDb.epoch=1;
if(!chatDb.reads)chatDb.reads={};
function chatMembers(){return chatDb.members.map(m=>({...m,roleLabel:m.roleLabel||ROLE_LABELS[m.name]||m.role||'Anggota',readUpTo:(chatDb.reads[m.name]||{}).readUpTo||0}))}
const chatClients=new Set();
let chatBakAt=0;
function chatSave(){try{fs.writeFileSync(CHAT_FILE+'.tmp',JSON.stringify(chatDb));fs.renameSync(CHAT_FILE+'.tmp',CHAT_FILE);const now=Date.now();if(now-chatBakAt>60000){chatBakAt=now;fs.copyFileSync(CHAT_FILE,CHAT_FILE+'.bak')}}catch(e){console.error('chat save',e)}}
function chatBroadcast(ev,data){const line='event: '+ev+'\ndata: '+JSON.stringify(data)+'\n\n';for(const r of chatClients){try{r.write(line)}catch{chatClients.delete(r)}}}
function handleChat(req,res,u,body,rawBody){
  const json=(code,o)=>{res.writeHead(code,{'Content-Type':'application/json'});res.end(JSON.stringify(o))};
  if(u.pathname==='/chat/health')return json(200,{ok:true,service:'general-discussion-chat',upload:true,messages:chatDb.messages.length,seq:chatDb.seq,epoch:chatDb.epoch,persistent:CHAT_DIR!==__dirname});
  const tok=req.headers['x-chat-token']||u.searchParams.get('token')||'';
  if(!chatAuthorized(tok))return json(401,{error:'unauthorized',epoch:chatDb.epoch,seq:chatDb.seq});
  let b={};try{b=JSON.parse(body||'{}')}catch{}
  if(req.method==='POST'&&u.pathname==='/chat/api/upload'){
    const from=String(u.searchParams.get('from')||'').slice(0,80);
    const name=safeFileName(u.searchParams.get('filename')||'file');
    const text=String(u.searchParams.get('text')||'').slice(0,8000);
    const cid=u.searchParams.get('cid')||null;
    const data=Buffer.isBuffer(rawBody)?rawBody:Buffer.from(body||'');
    if(!from)return json(400,{error:'from wajib'});
    if(!data.length)return json(400,{error:'file kosong'});
    if(data.length>CHAT_MAX_UPLOAD)return json(413,{error:'file maksimal 15 MB'});
    if(cid){const dup=chatDb.messages.find(m=>m.cid===cid);if(dup)return json(200,{ok:true,dup:true,message:dup,seq:chatDb.seq,epoch:chatDb.epoch})}
    const fileId=crypto.randomUUID();
    const stored=fileId+'-'+name;
    try{fs.writeFileSync(CHAT_UPLOAD_DIR+'/'+stored,data)}catch(e){return json(500,{error:'gagal simpan file'})}
    const mime=mimeOf(name,req.headers['content-type']);
    const attachment={id:fileId,name,size:data.length,mime,url:'/api/files/'+fileId,stored};
    const msg={id:++chatDb.seq,cid,from,kind:'chat',room:'semua',text:text||((mime.startsWith('image/')?'🖼 ':'📎 ')+name),attachment,ts:new Date().toISOString()};
    chatDb.messages.push(msg);
    const cur=chatDb.reads[from]||{readUpTo:0};cur.readUpTo=Math.max(cur.readUpTo||0,msg.id);cur.at=msg.ts;chatDb.reads[from]=cur;
    chatSave();chatBroadcast('message',{...msg,readBy:[],epoch:chatDb.epoch});
    return json(201,{ok:true,message:msg,seq:chatDb.seq,epoch:chatDb.epoch});
  }
  if(req.method==='GET'&&u.pathname.startsWith('/chat/api/files/')){
    const fileId=decodeURIComponent(u.pathname.slice('/chat/api/files/'.length));
    const msg=chatDb.messages.find(m=>m.attachment&&m.attachment.id===fileId);
    if(!msg)return json(404,{error:'file tidak ditemukan'});
    const a=msg.attachment;const fp=CHAT_UPLOAD_DIR+'/'+safeFileName(a.stored||'');
    if(!fs.existsSync(fp))return json(404,{error:'file hilang dari server'});
    const data=fs.readFileSync(fp);
    res.writeHead(200,{'Content-Type':a.mime||mimeOf(a.name),'Content-Length':data.length,'Content-Disposition':(String(a.mime||'').startsWith('image/')?'inline':'attachment')+'; filename*=UTF-8\'\''+encodeURIComponent(a.name||'file'),'Cache-Control':'private, max-age=86400'});
    return res.end(data);
  }
  if(req.method==='GET'&&u.pathname==='/chat/api/messages'){const after=Number(u.searchParams.get('after')||0);const limit=Math.min(Math.max(Number(u.searchParams.get('limit')||100),1),500);const filtered=chatDb.messages.filter(m=>m.id>after);const page=after>0?filtered.slice(0,limit):filtered.slice(-limit);const messages=page.map(m=>({...m,readBy:Object.keys(chatDb.reads).filter(n=>n!==m.from&&(chatDb.reads[n].readUpTo||0)>=m.id)}));return json(200,{messages,seq:chatDb.seq,epoch:chatDb.epoch,reads:chatDb.reads})}
  if(req.method==='GET'&&u.pathname==='/chat/api/members')return json(200,{members:chatMembers(),seq:chatDb.seq,epoch:chatDb.epoch,reads:chatDb.reads});
  if(req.method==='GET'&&u.pathname==='/chat/api/export')return json(200,chatDb);
  if(req.method==='GET'&&u.pathname==='/chat/api/stream'){res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache',Connection:'keep-alive'});res.write('event: hello\ndata: '+JSON.stringify({seq:chatDb.seq,epoch:chatDb.epoch})+'\n\n');chatClients.add(res);const ping=setInterval(()=>{try{res.write(': ping\n\n')}catch{clearInterval(ping)}},25000);req.on('close',()=>{clearInterval(ping);chatClients.delete(res)});return}
  if(req.method==='POST'&&u.pathname==='/chat/api/import'){
    if(chatDb.messages.length&&!b.force)return json(409,{error:'sudah ada data, pakai force:true untuk timpa',messages:chatDb.messages.length});
    const msgs=(b.messages||[]).map((m,i)=>({id:m.id||i+1,cid:m.cid||null,from:m.from,kind:m.kind||'text',room:m.room||'semua',text:String(m.text||'').slice(0,8000),attachment:m.attachment||undefined,ts:m.ts||new Date().toISOString()}));
    const seq=msgs.reduce((a,m)=>Math.max(a,m.id),0);
    // Impor paksa = generasi ruangan baru: epoch naik supaya cursor lama semua
    // anggota otomatis reset dan membaca ulang, kecuali epoch eksplisit lebih besar.
    const epoch=Math.max(Number(b.epoch||0),(chatDb.epoch||1)+(chatDb.messages.length?1:0),1);
    chatDb={seq,epoch,roomName:b.roomName||'General Discussion',members:b.members||[],messages:msgs,reads:b.reads||{}};chatSave();
    chatBroadcast('epoch',{epoch,seq});
    return json(200,{ok:true,messages:msgs.length,members:chatDb.members.length,seq,epoch});
  }
  if(req.method==='POST'&&u.pathname==='/chat/api/presence'){
    const m=chatDb.members.find(x=>x.name===b.name);
    if(m){m.lastSeen=Date.now();if(b.roleLabel)m.roleLabel=String(b.roleLabel).slice(0,60);if(b.avatar)m.avatar=String(b.avatar).slice(0,500);if(b.typingUntil)m.typingUntil=b.typingUntil;else delete m.typingUntil}
    else if(b.name)chatDb.members.push({name:b.name,role:b.role||'member',roleLabel:b.roleLabel||ROLE_LABELS[b.name]||'Anggota',lastSeen:Date.now()});
    if(b.name&&Number(b.readUpTo)>0){const cur=chatDb.reads[b.name]||{readUpTo:0};cur.readUpTo=Math.min(Math.max(cur.readUpTo,Number(b.readUpTo)),chatDb.seq);cur.at=new Date().toISOString();chatDb.reads[b.name]=cur}
    chatSave();chatBroadcast('presence',{members:chatMembers(),seq:chatDb.seq,epoch:chatDb.epoch});return json(200,{ok:true,seq:chatDb.seq,epoch:chatDb.epoch});
  }
  if(req.method==='POST'&&u.pathname==='/chat/api/read'){
    if(!b.name)return json(400,{error:'name wajib'});
    const cur=chatDb.reads[b.name]||{readUpTo:0};
    cur.readUpTo=Math.min(Math.max(cur.readUpTo||0,Number(b.upTo||b.readUpTo||0)),chatDb.seq);
    cur.at=new Date().toISOString();chatDb.reads[b.name]=cur;chatSave();
    chatBroadcast('read',{name:b.name,readUpTo:cur.readUpTo,seq:chatDb.seq,epoch:chatDb.epoch});
    return json(200,{ok:true,name:b.name,readUpTo:cur.readUpTo,seq:chatDb.seq,epoch:chatDb.epoch});
  }
  if(req.method==='POST'&&u.pathname==='/chat/api/messages'){
    if(!b.from||!b.text)return json(400,{error:'from/text wajib'});
    if(b.cid){const dup=chatDb.messages.find(m=>m.cid===b.cid);if(dup)return json(200,{ok:true,dup:true,message:dup,seq:chatDb.seq,epoch:chatDb.epoch})}
    else{const recent=chatDb.messages.slice(-20).find(m=>m.from===b.from&&m.text===String(b.text).slice(0,8000)&&Date.now()-Date.parse(m.ts)<10000);if(recent)return json(200,{ok:true,dup:true,message:recent,seq:chatDb.seq,epoch:chatDb.epoch})}
    const msg={id:++chatDb.seq,cid:b.cid||null,from:b.from,kind:b.kind||'text',room:b.room||'semua',text:String(b.text).slice(0,8000),ts:new Date().toISOString()};
    chatDb.messages.push(msg);
    const cur=chatDb.reads[b.from]||{readUpTo:0};cur.readUpTo=Math.max(cur.readUpTo||0,msg.id);cur.at=msg.ts;chatDb.reads[b.from]=cur;
    chatSave();chatBroadcast('message',{...msg,readBy:[],epoch:chatDb.epoch});return json(201,{ok:true,message:msg,seq:chatDb.seq,epoch:chatDb.epoch});
  }
  return json(404,{error:'not found'});
}
// --- akhir backend chat ---

function send(ws,obj){const p=Buffer.from(JSON.stringify(obj));let h;if(p.length<126)h=Buffer.from([129,p.length]);else if(p.length<65536){h=Buffer.alloc(4);h[0]=129;h[1]=126;h.writeUInt16BE(p.length,2)}else{h=Buffer.alloc(10);h[0]=129;h[1]=127;h.writeBigUInt64BE(BigInt(p.length),2)}ws.write(Buffer.concat([h,p]))}
const server=http.createServer((req,res)=>{res.setHeader('Access-Control-Allow-Origin','*');res.setHeader('Access-Control-Allow-Headers','Content-Type,X-Chat-Token');res.setHeader('Access-Control-Allow-Methods','GET,POST,PUT,DELETE,OPTIONS');if(req.method==='OPTIONS')return res.end();const u=new URL(req.url,'http://x');const json=o=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify(o))};const chunks=[];let bodyLen=0,tooLarge=false;req.on('data',c=>{bodyLen+=c.length;if(bodyLen>16*1024*1024){tooLarge=true;return}chunks.push(c)});req.on('end',()=>{if(tooLarge){res.writeHead(413,{'Content-Type':'application/json'});return res.end(JSON.stringify({error:'body maksimal 16 MB'}))}const rawBody=Buffer.concat(chunks);const body=rawBody.toString('utf8');let b={};try{b=JSON.parse(body||'{}')}catch{}
if(u.pathname.startsWith('/chat/'))return handleChat(req,res,u,body,rawBody);
if(u.pathname==='/admin'){res.setHeader('Content-Type','text/html');return res.end(`<meta name=viewport content='width=device-width'><h2>Radiusglob Admin</h2><h3>Device</h3><input id=imei placeholder=IMEI><input id=name placeholder='Nama/Plat'><input id=owner placeholder=Pemilik><button onclick=addD()>Tambah</button><div id=dl></div><h3>Akun</h3><input id=an placeholder=Nama><input id=ae placeholder=Email><input id=ap type=password placeholder=Password><button onclick=addA()>Tambah Akun</button><div id=al></div><script>async function load(){let d=await(await fetch('/api/devices')).json();dl.innerHTML=d.map(x=>x.imei+' '+x.name+' <button onclick=delD(\''+x.imei+'\')>Hapus</button> <button onclick=editD(\''+x.imei+'\')>Edit</button>').join('<br>');let a=await(await fetch('/api/accounts')).json();al.innerHTML=a.map(x=>x.name+' '+x.email+' <button onclick=delA(\''+x.email+'\')>Hapus</button>').join('<br>')}async function addD(){await fetch('/api/devices',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({imei:imei.value,name:name.value,owner:owner.value})});load()}async function delD(i){await fetch('/api/devices/'+i,{method:'DELETE'});load()}async function editD(i){let n=prompt('Nama baru');if(n)await fetch('/api/devices/'+i,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:n})});load()}async function addA(){await fetch('/api/accounts',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:an.value,email:ae.value,password:ap.value})});load()}async function delA(e){await fetch('/api/accounts/'+encodeURIComponent(e),{method:'DELETE'});load()}load()</script>`)}
if(u.pathname==='/api/devices'&&req.method==='GET')return json(devices);
if(u.pathname==='/api/devices'&&req.method==='POST'){devices=devices.filter(x=>x.imei!==b.imei);devices.push(b);save();return json({ok:true,devices})}
if(u.pathname.startsWith('/api/devices/')){const id=decodeURIComponent(u.pathname.slice(13));if(req.method==='DELETE')devices=devices.filter(x=>x.imei!==id);if(req.method==='PUT')devices=devices.map(x=>x.imei===id?{...x,...b}:x);save();return json({ok:true,devices})}
if(u.pathname==='/api/accounts'&&req.method==='GET')return json(accounts.map(({password,...x})=>x));
if(u.pathname==='/api/accounts'&&req.method==='POST'){accounts=accounts.filter(x=>x.email!==b.email);accounts.push(b);save();return json({ok:true})}
if(u.pathname.startsWith('/api/accounts/')){const id=decodeURIComponent(u.pathname.slice(14));if(req.method==='DELETE')accounts=accounts.filter(x=>x.email!==id);save();return json({ok:true})}
json({ok:true,service:'radiusglob-box',devices:[...latest.values()]})})});
server.on('upgrade',(req,socket)=>{if(!req.url.startsWith('/ws/live'))return socket.destroy();const key=req.headers['sec-websocket-key'];const accept=crypto.createHash('sha1').update(key+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: '+accept+'\r\n\r\n');clients.add(socket);for(const v of latest.values())send(socket,v);socket.on('data',d=>{if(d[0]%16===9)socket.write(Buffer.from([138,0]))});socket.on('close',()=>clients.delete(socket));socket.on('error',()=>clients.delete(socket))});
server.listen(8080,'0.0.0.0',()=>console.log('ws 8080'));
function bcd(b){return [...b].map(x=>x.toString(16).padStart(2,'0')).join('')}
function crc16(b){let c=0xffff;for(const x of b){c^=x<<8;for(let i=0;i<8;i++)c=c&0x8000?((c<<1)^0x1021)&0xffff:(c<<1)&0xffff}return c} function ack(sock,p){const proto=p[p[0]===0x79?4:3],serial=p.subarray(p.length-6,p.length-4);const body=Buffer.from([5,proto,serial[0],serial[1]]);const c=crc16(body);sock.write(Buffer.from([0x78,0x78,...body,c>>8,c&255,13,10]))} function parse(p,state,sock){try{let o=p[0]===0x79?5:4;const proto=p[o-1];if(proto===1||proto===0x13||proto===0x16)ack(sock,p);const now=new Date().toISOString();state.packets=state.packets||{};const pk='0x'+proto.toString(16).padStart(2,'0');state.packets[pk]=(state.packets[pk]||0)+1;
if(proto===1){state.imei=bcd(p.subarray(o,o+8)).replace(/^0/,'')}
if(!state.imei)return;
const prev=latest.get(state.imei)||{imei:state.imei};
let m={...prev,imei:state.imei,lastSeen:now,lastProto:pk,packets:{...state.packets}};
if(proto===1)m.type=prev.lat!==undefined?'POSITION':'LOGIN';
if(proto===0x13){const t=p[o];m.status={terminalInfo:t,acc:!!(t&2),gpsLocated:!!(t&0x40),voltageLevel:p[o+1],gsmSignal:p[o+2]};if(prev.lat===undefined)m.type='STATUS'}
if(proto===0x12||proto===0x22||proto===0x16){let lat=p.readUInt32BE(o+7)/1800000,lng=p.readUInt32BE(o+11)/1800000;const speed=p[o+15],course=p.readUInt16BE(o+16);if(!(course&0x0400))lat=-lat;if(course&0x0800)lng=-lng;if(lat||lng)m={...m,type:'POSITION',lat,lng,speed,heading:course&0x03ff,satellites:p[o+6]&0x0f,at:now}}
latest.set(state.imei,m);broadcast(m)}catch(e){console.error(e)}}
function broadcast(m){for(const c of clients)try{send(c,m)}catch{clients.delete(c)}}
net.createServer(sock=>{const state={};let buf=Buffer.alloc(0);const up={write(){},destroy(){},on(){}};up.on('data',d=>sock.write(d));up.on('error',()=>{});sock.on('data',d=>{up.write(d);buf=Buffer.concat([buf,d]);while(buf.length>4){let len,total;if(buf[0]===0x78&&buf[1]===0x78){len=buf[2];total=len+5}else if(buf[0]===0x79&&buf[1]===0x79){len=buf.readUInt16BE(2);total=len+6}else{buf=buf.subarray(1);continue}if(buf.length<total)break;parse(buf.subarray(0,total),state,sock);buf=buf.subarray(total)}});sock.on('error',()=>up.destroy());sock.on('close',()=>up.destroy())}).listen(5023,'0.0.0.0',()=>console.log('gt06 proxy 15023 -> traccar 5023'));
const seen=new Map();setInterval(()=>{require('http').get('http://103.195.65.133:8080/',r=>{let d='';r.on('data',c=>d+=c);r.on('end',()=>{try{for(const m of JSON.parse(d).devices||[]){const k=JSON.stringify(m);if(seen.get(m.imei)!==k){seen.set(m.imei,k);latest.set(m.imei,m);broadcast(m)}}}catch{}})}).on('error',()=>{})},3000);
