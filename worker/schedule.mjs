export const CAPACITY=250;
const fmt=new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/London',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
export function due(when,rows){
 const p=Object.fromEntries(fmt.formatToParts(when).map(x=>[x.type,x.value]));
 if(p.hour!=='19'||p.minute!=='00')return null;
 const tomorrow=new Date(Date.UTC(+p.year,+p.month-1,+p.day+1)).toISOString().slice(0,10);
 const event=rows.find(r=>r.date===tomorrow);return event?{event}:null;
}
export function reminder(event){
 const revised=!event.event_id.includes(event.date.replaceAll('-',''));
 const bin=event.collection==='Black bins'?'black':'green recycling';
 const date=new Intl.DateTimeFormat('en-GB',{weekday:'long',day:'numeric',month:'long',timeZone:'UTC'}).format(new Date(event.date+'T00:00:00Z'));
 const body=revised?"Don't forget to put your "+bin+" bin out tonight. Collection is "+date+" this week.":'Put your '+bin+' bin out tonight.';
 return {title:event.collection+' tomorrow!',body,tag:event.event_id};
}
