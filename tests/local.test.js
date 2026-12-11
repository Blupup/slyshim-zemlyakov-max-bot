import test from 'node:test';
import assert from 'node:assert/strict';
import {LocalBot,LocalKeyboard} from '../local/transport.js';

test('локальный транспорт отображает кнопки и не вызывает MAX API',async()=>{
 const bot=new LocalBot('');
 bot.command('start',async(ctx)=>ctx.reply('Привет!',{attachments:[LocalKeyboard.inlineKeyboard([
  [LocalKeyboard.button.callback('Начать','start:yes')]
 ])]}));
 bot.on('message_callback',async(ctx)=>ctx.reply(`Нажата: ${ctx.callback.payload}`));
 const user={id:'10001',name:'Тест',username:'test'};
 await bot.dispatch(user,'/start');
 const first=bot.getMessages(user.id);
 assert.equal(first.length,1);
 assert.equal(first[0].text,'Привет!');
 assert.deepEqual(first[0].buttons,[{text:'Начать',payload:'start:yes'}]);
 assert.deepEqual(first[0].buttonRows,[first[0].buttons]);
 await bot.dispatch(user,'','start:yes');
 assert.equal(bot.getMessages(user.id,first[0].id)[0].text,'Нажата: start:yes');
});

test('уведомления разным тестовым пользователям разделены',async()=>{
 const bot=new LocalBot('');
 await bot.api.sendMessageToUser(20001,'Сообщение модератору',{});
 assert.equal(bot.getMessages('20001').at(-1).text,'Сообщение модератору');
 assert.equal(bot.getMessages('30001').length,0);
});
