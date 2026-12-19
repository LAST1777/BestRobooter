'use strict';
// Robooter 4.3.15 · FrameV2Body, FrameV2SegmentHandler, Cmds.
// All requests here fit in a single 20-byte BLE packet.
const Robooter = (() => {
  const HEAD = 1, MASTER = 8, PERIOD = 350;
  function crc16(bytes) {
    let n = 0xffff;
    for (const byte of bytes) {
      n ^= byte;
      for (let i=0; i<8; i++) n = (n >>> 1) ^ ((n & 1) ? 0xa001 : 0);
    }
    return n;
  }

  function frame(node, cmd, payload=[]) {
    if (payload.length > 13 || ![node,cmd,...payload].every(b => Number.isInteger(b) && b>=0 && b<=255))
      throw new RangeError('Trame incorrecte');
    const data = [242,node,cmd,payload.length,0,...payload];
    const crc = crc16(data);
    return Uint8Array.from([...data,crc & 255,crc >>> 8]);
  }

  function decoder(receive, reject) {
    let buf = [], last = 0;
    const groups = new Map();
    return bytes => {
      const now = performance.now();
      if (now-last > 1500) buf=[];
      last=now;
      buf.push(...bytes);
      while (buf.length) {
        const pos=buf.indexOf(242);
        if (pos !== 0) {
          buf.splice(0, pos<0 ? buf.length : pos);
          reject('synchro');
        }
        if (buf.length<5) return;
        const [,node,cmd,size,seg]=buf;
        const kind=seg>>6, index=seg&63;
        const remaining=size-index*13;
        const count=kind ? Math.min(13,remaining) : size;
        if ((!kind && (index || size>13)) ||
            (kind===1 && (index || size<=13)) ||
            (kind===2 && (!index || remaining<=13)) ||
            (kind===3 && (!index || remaining<1 || remaining>13))) {
          buf.shift(); reject('format'); continue;
        }
        const end=5+count;
        if (buf.length<end+2) return;
        if (crc16(buf.slice(0,end)) !== (buf[end] | buf[end+1]<<8)) {
          buf.shift(); reject('CRC'); continue;
        }
        const part=buf.splice(0,end+2).slice(5,end);
        if (!kind) { receive(node,cmd,part); continue; }
        const key=node*256+cmd;
        if (kind===1) groups.set(key,{size,now,data:[]});
        const entry=groups.get(key);
        if (!entry || entry.size!==size || entry.data.length!==index*13 || now-entry.now>3000) {
          groups.delete(key); reject('segment'); continue;
        }
        entry.data.push(...part);
        if (kind===3) {
          groups.delete(key);
          if (entry.data.length===size) receive(node,cmd,entry.data);
        }
      }
    };
  }

  // Node, legacy V2, V2S1/V2S5, minimum reply length, query parameters.
  function queries(modern,type) {
    const table={
      head:[HEAD,129,176,4], motor:[MASTER,69,180,6], battery:[MASTER,86,177,3],
      audio:[HEAD,88,162,3], language:[HEAD,98,171,1], lights:[MASTER,82,185,5],
      options:[HEAD,131,160,4], drive:[MASTER,68,164,7],
      panel:[HEAD,4,4,7], controller:[MASTER,4,4,7],
      error:[MASTER,193,193,1]
    };
    if (modern) {
      table.model=[HEAD,null,13,3];
      if (type!==9) table.profile=[HEAD,null,59,20,[255,0]];
      table.standby=[HEAD,null,167,1];
      table.switches=[HEAD,null,58,2,[255,0]];
      table.pack=[type===9?HEAD:MASTER,null,59,2,[255,0]];
    }
    return Object.fromEntries(Object.entries(table).map(([name,[node,old,cmd,min,args=[]]]) =>
      [name,{node,cmd:modern?cmd:old,min,args}]));
  }
  return {HEAD,MASTER,PERIOD,frame,decoder,queries};
})();
