// Локальный транспорт: вместо внешнего MAX API доставляет сообщения в память процесса.
// Обработчики, права доступа, диалоги и БД остаются теми же, что у реального бота.
function makeEntry(text,options,mine){
  const keyboard=(options.attachments||[]).find(a=>a?.type==='inline_keyboard');
  const rows=keyboard?.rows || [];
  const buttonRows=rows.map(row=>row.filter(x=>x?.type==='callback')
    .map(x=>({text:x.text,payload:x.payload}))).filter(row=>row.length);
  const buttons=buttonRows.flat();
  const attachments=(options.attachments||[]).filter(a=>['image','video','file'].includes(a?.type)&&a.payload?.key);
  return {text:String(text||''),buttons,buttonRows,attachments,mine,time:new Date().toISOString()};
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
    this.messages=new Map();this.sequence=0;
    this.api={sendMessageToUser:async(id,text,options)=>this.add(id,text,options)};
  }
  async add(userId,text,options={},mine=false){
    const entry=makeEntry(text,options,mine);
    const id=String(userId);
    if(this.history)return this.history.save(id,entry);
    if(!this.messages.has(id))this.messages.set(id,[]);
    entry.id=++this.sequence;
    this.messages.get(id).push(entry);
    return entry;
  }
  on(name,fn){this.events.set(name,fn);return this;}
  command(name,fn){this.commands.set(name,fn);return this;}
  getMessages(id,after=0,before=null){
    if(this.history)return this.history.read(String(id),after,before);
    return (this.messages.get(String(id))||[]).filter(x=>x.id>after);
  }
  async dispatch(user,text,buttonPayload,attachments=[],sourceId=null){
    const userId=String(user.id);
    if(this.history&&(text||attachments.length))
      await this.add(userId,text,{attachments},true);
    const ctx={
      messageId:sourceId,
      editMessage:async(options)=>{
        if(!sourceId||!await this.history?.edit(userId,sourceId,makeEntry(options.text,options,false)))
          throw new Error('Сообщение отсутствует');
        return {success:true};
      },
      user:{user_id:Number(userId),name:user.name,username:user.username},
      reply:async(body,options)=>this.add(userId,body,options),
      message:{body:{text:text||'',attachments}},
      callback:{payload:buttonPayload||''}
    };
    const event=buttonPayload!==undefined?'message_callback':'message_created';
    const match=!buttonPayload && typeof text==='string' && text.match(/^\/(\w+)(?:\s|$)/);
    const handler=match?this.commands.get(match[1])||this.events.get(event):this.events.get(event);
    if(!handler)throw new Error('Нет обработчика события '+event);
    await handler(ctx);
  }
}
