// Send short mono buffers to the recorder. The processor's output stays silent.
class VoiceInput extends AudioWorkletProcessor{
 constructor(){
  super()
  this.buffer=new Float32Array(1600);this.used=0
  this.port.onmessage=e=>{if(e.data==='stop'){this.flush();this.port.postMessage('done');this.closed=true}}
 }
 flush(){
  if(!this.used)return
  const data=this.buffer.slice(0,this.used)
  this.port.postMessage(data,[data.buffer]);this.used=0
 }
 process(inputs){
  if(this.closed)return false
  const input=inputs[0]?.[0]
  if(input)for(const value of input){
   this.buffer[this.used++]=value
   if(this.used===this.buffer.length)this.flush()
  }
  return true
 }
}
registerProcessor('nexo-voice-input',VoiceInput)
