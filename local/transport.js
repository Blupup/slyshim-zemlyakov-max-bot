// Локальный транспорт: вместо внешнего MAX API доставляет сообщения в память процесса.
// Обработчики, права доступа, диалоги и БД остаются теми же, что у реального бота.
const messages = new Map();
let sequence = 0;

function add(userId, text, options={}) {
  const id = String(userId);
  if(!messages.has(id)) messages.set(id,[]);
  const keyboard=(options.attachments||[]).find(a=>a?.type==='inline_keyboard');
  const rows=keyboard?.rows || [];
  const entry={id:++sequence,text:String(text||''),buttons:rows.flat().filter(x=>x?.type==='callback').map(x=>({text:x.text,payload:x.payload})),time:new Date().toISOString()};
  const list=messages.get(id);list.push(entry);if(list.length>300)list.splice(0,list.length-300);
  return entry;
}
export const LocalKeyboard={
  button:{
    callback:(text,payload)=>({type:'callback',text,payload}),
    requestContact:(text)=>({type:'request_contact',text})
  },
  inlineKeyboard:(rows)=>({type:'inline_keyboard',rows})
};
export class LocalBot {
  constructor(){
    this.events=new Map();this.commands=new Map();
    this.api={sendMessageToUser:async(id,text,options)=>add(id,text,options)};
  }
  on(name,fn){this.events.set(name,fn);return this;}
  command(name,fn){this.commands.set(name,fn);return this;}
  getMessages(id,after=0){return (messages.get(String(id))||[]).filter(x=>x.id>after);}
  async dispatch(user,text,buttonPayload){
    const userId=String(user.id);
    const ctx={
      user:{user_id:Number(userId),name:user.name,username:user.username},
      reply:async(body,options)=>add(userId,body,options),
      message:{body:{text:text||'',attachments:[]}},
      callback:{payload:buttonPayload||''}
    };
    const event=buttonPayload!==undefined?'message_callback':'message_created';
    const match=!buttonPayload && typeof text==='string' && text.match(/^\/(\w+)(?:\s|$)/);
    const handler=match?this.commands.get(match[1])||this.events.get(event):this.events.get(event);
    if(!handler)throw new Error('Нет обработчика события '+event);
    await handler(ctx);
  }
}
