'use strict';
// Recompress only PNG's lossless pixel stream; keep dimensions, pixels and metadata.
const zlib=require('node:zlib'),{promisify}=require('node:util');
const inflate=promisify(zlib.inflate),deflate=promisify(zlib.deflate);
const table=Array.from({length:256},(_,n)=>{for(let i=0;i<8;i++)n=n&1?0xedb88320^(n>>>1):n>>>1;return n>>>0});
function crc(bytes){let n=0xffffffff;for(const b of bytes)n=table[(n^b)&255]^(n>>>8);return (n^0xffffffff)>>>0}
async function compactPNG(bytes){
 if(!bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))return bytes;
 const chunks=[],data=[];let size=0;
 for(let at=8;at+12<=bytes.length;){
  const n=bytes.readUInt32BE(at),end=at+n+12;if(end>bytes.length)return bytes;
  const kind=bytes.toString('ascii',at+4,at+8);if(kind==='acTL')return bytes;
  chunks.push({kind,bytes:bytes.subarray(at,end)});
  if(kind==='IDAT'){data.push(bytes.subarray(at+8,end-4));size+=n}
  at=end;
 }
 if(!data.length)return bytes;
 try{
  const raw=await inflate(Buffer.concat(data),{maxOutputLength:64*1024*1024});
  const packed=await deflate(raw,{level:9});
  if(packed.length+256>=size)return bytes;
  const chunk=Buffer.alloc(packed.length+12);chunk.writeUInt32BE(packed.length);chunk.write('IDAT',4,'ascii');packed.copy(chunk,8);chunk.writeUInt32BE(crc(chunk.subarray(4,-4)),chunk.length-4);
  let inserted=false;
  return Buffer.concat([bytes.subarray(0,8),...chunks.flatMap(c=>c.kind!=='IDAT'?[c.bytes]:inserted?[]:(inserted=true,[chunk]))]);
 }catch{return bytes} // Oversized or nonstandard streams keep their original bytes.
}
module.exports={compactPNG};
