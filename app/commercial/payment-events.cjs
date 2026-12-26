'use strict';
// Server integration port only. Never expose this receiver through desktop RPC.
// verifyNotification checks provider signature, merchant/app id and paid state.
// claimTransaction atomically binds a channel transaction ID to exactly one order.
function createPaymentReceiver({verifyNotification,transaction}){
 if(typeof verifyNotification!=='function'||typeof transaction!=='function')throw Error('支付接入需要验签适配器和原子事务存储');
 return async function receive(notification){
  const e=await verifyNotification(notification);
  if(!e||!['alipay','wechat_pay','card','app_store'].includes(e.channel)||!['eventId','orderId','transactionId','currency'].every(k=>typeof e[k]==='string'&&e[k].length>0&&e[k].length<200)||!Number.isSafeInteger(e.amountMinor)||e.amountMinor<0||e.status!=='paid')throw Error('未通过到账核验');
  const eventKey=e.channel+':'+e.eventId;
  return transaction(async tx=>{
   const order=await tx.orderForUpdate(e.orderId);
   if(!order||order.paymentChannel!==e.channel||order.currency!==e.currency||order.amountMinor!==e.amountMinor)throw Error('支付结果与商户订单不一致');
   if(await tx.hasEvent(eventKey))return {orderId:e.orderId,duplicate:true};
   if(order.status==='paid'){
    if(order.transactionId!==e.transactionId)throw Error('订单已绑定另一笔付款');
    await tx.recordEvent(eventKey,e);return {orderId:e.orderId,duplicate:true};
   }
   if(order.status!=='pending'||!order.accountId||!order.grant)throw Error('订单不能发放权益');
   const bound=await tx.claimTransaction(e.channel,e.transactionId,e.orderId);
   if(bound!==e.orderId)throw Error('该支付交易已绑定其他订单');
   // Grant comes from the server-created order/catalog, not webhook fields or the app.
   await tx.grantEntitlement(order.accountId,order.grant,{orderId:e.orderId});
   await tx.markPaid(e.orderId,e.transactionId);
   await tx.recordEvent(eventKey,e);
   return {orderId:e.orderId,applied:true};
  });
 };
}
module.exports={createPaymentReceiver};
