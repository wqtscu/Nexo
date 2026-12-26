'use strict';
const {spawn}=require('node:child_process'),path=require('node:path');
const root=path.resolve(__dirname,'..');
if(process.platform!=='darwin')throw Error('Nexo 需要 macOS');
const child=spawn('/bin/zsh',[path.join(root,'macOS','启动原生调试.command')],{cwd:root,stdio:'inherit'});
child.on('exit',code=>process.exit(code??1));
child.on('error',error=>{console.error(error.message);process.exit(1)});
