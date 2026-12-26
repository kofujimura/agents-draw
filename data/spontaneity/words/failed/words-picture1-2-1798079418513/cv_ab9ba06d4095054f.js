
const sin=Math.sin,cos=Math.cos,exp=Math.exp,pow=Math.pow,abs=Math.abs
let seed=31415
function r(){seed=seed*16807%2147483647;return seed/2147483647}
function rr(a,b){return a+(b-a)*r()}
function pick(a){return a[Math.floor(r()*a.length)]}
function sat(t){return Math.max(0,Math.min(t,1))}
function mix(a,b,t){return a+(b-a)*t}
function rgb(a,b,t){
 t=sat(t)
 let hex='0123456789abcdef'
 let s='#'
 for(let k=0;k<3;k++){
  let v=Math.round(mix(a[k],b[k],t))
  s+=hex[Math.floor(v/16)]+hex[v%16]
 }
 return s
}
function grad(pal,y){
 let i=1
 while(i<pal.length-1 && y>pal[i][0])i++
 let a=pal[i-1],b=pal[i]
 return rgb(a[1],b[1],(y-a[0])/(b[0]-a[0]))
}
function line(points,color,width,opacity=1,brush='plain',curve=true){
 draw(stroke({points,color,width,opacity:sat(opacity),brush,curve}))
}
function area(points,color,opacity=1,curve=true,brush='plain'){
 draw(fill({brush,points:points.map(p=>[p[0],p[1],1]),color,opacity,curve}))
}
function dot(x,y,w,c,a=1){line([[x,y,1]],c,w,a)}
function oval(x,y,w,h,c,a=1){
 area(range(20).map(i=>[x+w*cos(i*0.314159),y+h*sin(i*0.314159)]),c,a)
}
function shift(p,x,y){
 return p.map(q=>[q[0]+x,q[1]+y,q[2]])
}

// Wind combed high cloud
const sky=[
 [-25,[11,19,44]],[0,[14,24,50]],[70,[26,43,71]],
 [145,[53,76,102]],[205,[83,105,125]],[257,[119,132,149]],
 [293,[150,146,166]],[327,[177,147,166]],[355,[205,149,157]],[383,[239,166,148]],[402,[255,197,159]]]
function drift(x,y){
 return (3.5*sin(x*.008+y*.017)+1.7*cos(x*.021-y*.025)+2.2*sin(x*.006+y*.04)+3*sin(.004*x+2))*sat((403-y)/80)
}
for(let y=-10;y<410;y+=2.4){
 let p=range(26).map(i=>{
 let x=-20+i*42
 return [x,y+drift(x,y)+rr(-.9,.9),rr(.8,1)]
 })
 line(p,grad(sky,y+rr(-6,6)),9,1)
}
for(let i=0;i<455;i++){
 let y=rr(-6,401),x0=rr(-300,860),w=rr(145,820)
 if(i<120){x0=-40;w=1100}
 let d=rr(-33,36),a=rr(.15,.48),ph=rr(0,7)
 let p=range(23).map(j=>{
 let x=x0+j*w/22
 return [x,y+drift(x,y)+1.7*sin(x*.016+ph)+rr(-.9,.9),rr(.4,1)*sat(Math.min(j,22-j)*.4+.14)]
 })
 line(p,grad(sky,y+d),rr(1,8),a,i%6==0?'paint':'plain')
 if(i%3==1)line(shift(p,0,-2.3),pick(['#0a152d','#f7d1b8','#c9e2eb']),rr(1,2.4),rr(.032,.145))
}
// stars
for(let i=0;i<77;i++){
 let x=rr(6,994),y=rr(4,234)
 if(i%8==2)y=rr(195,284)
 let w=rr(.86,2.55)
 if(i%10==0)w=rr(2.8,3.68)
 let c=pick(['#ffe9c5','#fff9e7','#f1ede4','#ebeff4']),a=rr(.51,1)
 if(w>2.2){dot(x,y,w*3,c,.038);dot(x,y,w*1.63,c,.1)}
 dot(x,y,w,c,a)
}
// offshore hills
function hill(profile,col,alpha,haze,bottom){
 let p=[]
 for(let j=1;j<profile.length;j++){
 let u=profile[j-1],v=profile[j],n=Math.ceil((v[0]-u[0])/3)
 for(let k=0;k<n;k++)p.push([mix(u[0],v[0],k/n),mix(u[1],v[1],k/n)+rr(-.67,.67)])
 }
 let end=profile[profile.length-1][0]
 area(p.concat([[end,bottom],[-10,bottom]]),col,alpha,false)
 for(let i=0;i<45;i++){
 let a=rr(0,1)
 let start=Math.floor(rr(0,p.length*.9)),h=[]
 for(let k=start;k<Math.min(start+rr(24,95),p.length);k++){
 let v=p[k]
 h.push([v[0],mix(v[1],bottom,a)+rr(-.45,.45),rr(.2,.8)])
 }
 if(h.length>1)line(h,haze,rr(1,5),rr(.036,.16))
 }
}
hill([[-10,344],[42,337],[70,343],[98,336],[118,338],[144,332],[157,334],[173,340],[190,342],[207,348],[221,348],[248,356],[266,354],[281,359],[296,357],[312,362],[327,363],[359,373],[382,374],[401,379],[417,379],[443,387],[473,391]],'#745e81',.47,'#ffc4ad',391)
hill([[-10,343],[21,337],[28,337],[41,333],[58,336],[68,339],[93,342],[120,350],[140,348],[164,353],[187,357],[209,361],[233,360],[257,366],[277,366],[305,372],[322,371],[355,381],[379,382],[415,390],[433,392]],'#48516d',.71,'#d19aa0',392)
hill([[-10,332],[11,335],[36,342],[58,343],[80,347],[112,356],[132,359],[150,358],[164,362],[200,366],[219,372],[251,374],[270,378],[288,377],[307,380],[324,384],[360,387],[389,392]],'#263b54',.91,'#7b7994',392)
function bar(y,w,c,a=1,x=-10,x2=1010){
 line([[x,y,1],[x2,y,1]],c,w,a)
}
bar(393,3,'#ffc59f')
bar(394,1.6,'#ffe1b8')
bar(398,5.8,'#36455b')
bar(397,1.6,'#536377')
bar(400,1.4,'#24344b')
bar(402,2.5,'#f6b296')

// Reflected dusk
seed=7788
const tide=[
 [400,[222,157,143]],[463,[188,128,120]],[531,[151,102,91]],
 [605,[120,88,84]],[670,[85,65,69]],[765,[64,46,63]],[880,[47,36,57]],[1020,[27,24,44]]]
const pool=[
 [400,[245,169,127]],[480,[244,164,105]],[581,[231,151,69]],
 [695,[251,173,67]],[791,[245,164,53]],[920,[199,102,38]],[1020,[147,71,28]]]
function beam(x,y){
 let t=(y-400)/600
 let w=93+139*t
 let u=(x-(559+t*63+16*sin(14*t)))/w
 return sat(.08+1.11*exp(-pow((y-739)/230,2)))*exp(-u*u)
}
for(let y=408;y<1010;y+=4){
 bar(y,9,grad(tide,y))
 for(let i=0;i<12;i++){
 let x=580+rr(-315,322)
 line([[x-184,y,.05],[x,y,1],[x+176,y,.03]],grad(pool,y),10,.46*beam(x,y))
 }
}
bar(403,2,'#f9bd9b')
bar(405,1.5,'#bf7773')
bar(406,1.2,'#ffcfaa')
seed=965
let row=0
for(let y=408;y<1035;){
 let t=(y-410)/600
 let w=11+62*pow(t,.87),h=2.1+12.6*t
 let phase=rr(0,7)
 for(let x=-w;x<1000+w;){
 let len=w*rr(.61,1.36)
 let z=y+h*(rr(-.33,.33)+.35*sin(x*.03+phase))
 let sag=h*rr(.28,.87)
 let f=len*rr(1.06,1.47),a=rr(.35,.64)
 let b=beam(x,z),g=sat(b*rr(.48,1.4)+rr(-.15,.15))
 let p=[[x-f*.5,z-sag,rr(.08,.52)],[x-f*.31,z-sag*.3,rr(.54,.9)],[x+f*(a-.5),z,1],[x+f*.33,z-sag*.36,rr(.53,.94)],[x+f*.5,z-sag*rr(.8,1.32),rr(.09,.41)]]
 let ink=rgb([20,17,40],[157,68,20],g)
 let dim=rgb([45,38,60],[190,80,30],g)
 let c=pick([[236,159,145],[236,183,155],[196,163,162],[164,162,175],[212,156,133],[242,195,147]])
 let gleam=rgb(c,[255,rr(158,211),rr(53,110)],g*1.7)
 let dh=h*rr(.67,1.13)
 line(shift(p,0,h*.22),dim,Math.max(1,dh*1.35),rr(.21,.48)*(.36+.82*pow(t,.35)))
 line(shift(p,0,h*.29),ink,Math.max(1,dh*.71),rr(.36,.95)*(.16+.92*pow(t,.36)))
 line(shift(p,0,-.16*h),gleam,Math.max(1,dh*rr(.34,.85)),sat(rr(.14,.64)*(1-.63*t)+g*.55))
 if(r()<.52+g*.33){
 let gold=rgb([252,210,183],[255,rr(196,243),rr(90,166)],sat(g*1.7))
 let q=shift(p,rr(-.11,.14)*len,h*rr(-.47,-.11))
 if(r()<.68)q=q.slice(0,4)
 if(r()<.6)q=q.slice(1)
 line(q,gold,Math.max(1,dh*rr(.10,.36)),sat(rr(.08,.52)*(1-t*.76)+g*rr(.45,.95)))
 }
 if(t>.23 && seed%4==2){
 let q=p.map((v,i)=>[v[0]+.03*len,v[1]+.5*sin(i*2+x),.88*v[2]])
 line(shift(q,0,-.22*h),gleam,Math.max(2,dh*.61),.39,'paint')
 }
 x+=len
 }
 y+=h*rr(.86,1.05)
 row++
}

// Pieces of the evening sky, held still
seed=8161
function isle(x,y,w,h,n){
 const pt=(u,v)=>[x+u*w,y+v*h]
 const sc=p=>p.map(a=>[x+a[0]*w,y+a[1]*h,a[2]])
 function str(p,c,d,o=1,b='plain'){line(sc(p),c,Math.max(1,d*h),o,b)}
 // a shadow gathers at the meniscus
 let under=[[-1.19,.21,.05],[-.77,.66,.52],[-.08,.96,.9],[.71,.69,.6],[1.18,.15,.02]]
 str(under,'#110e26',.52,.49)
 str(under,'#211b38',.23,.69)
 area(sc([[-1,-.07],[-.85,-.51],[-.53,-.8],[.02,-1],[.48,-.92],[.8,-.69],[.99,-.25],[.94,.25],[.58,.77],[.13,.98],[-.35,.88],[-.7,.49]]),'#142342')
 let cols=[[-1,[250,179,152]],[-.82,[225,156,144]],[-.66,[203,148,152]],[-.34,[141,129,150]],[-.05,[102,116,143]],[.22,[68,86,113]],[.51,[41,62,92]],[.81,[24,42,72]],[1,[18,35,65]]]
 let rows=n>2?32:18
 function slice(t){
 let u=Math.sqrt(sat(1-t*t))
 let L=-(t<-.13?.97:.956)*u+.032
 let R=.963*u+.032
 let p=range(12).map(j=>{
 let v=mix(L,R,j/11)
 return [v,t+.08*sin(v*3+n)*(.97-abs(t))-(t+.34)*.22*v*v-.035*v+rr(-.02,.02),j==0||j==11?.09:rr(.69,1)]
 })
 return p
 }
 for(let j=0;j<rows;j++){
 let t=.91-1.82*j/(rows-1)
 let p=slice(t)
 str(p,grad(cols,t+rr(-.08,.08)),3.9/rows,.99)
 if(j%3==0)str(p,grad(cols,t+rr(-.19,.24)),2.47/rows,.83,'paint')
 }
 for(let j=0;j<rows;j++){
 let t=rr(-.86,.66),p=slice(t).slice(Math.floor(rr(0,4)),Math.floor(rr(7,13)))
 str(p,grad(cols,t+rr(-.42,.26)),rr(.026,.094),rr(.19,.62))
 }
 str([[-.99,-.11,.21],[-.72,-.58,.74],[-.23,-.89,1],[.22,-.94,.84],[.62,-.77,.2]],'#ffd09e',.067,.79)
 str([[-.97,.06,.08],[-.68,.39,.51],[-.09,.72,.84],[.53,.57,.6],[.87,.24,.04]],'#667196',.07,.43)
 if(n>2){
 let stars=n==3?[[-.51,-.21],[.18,.18],[.57,-.09],[-.14,.42]]:[[-.67,-.03],[-.22,.43],[.23,-.07],[.54,.21],[.31,.42]]
 for(let j=0;j<stars.length;j++){
 let q=stars[j],z=pt(q[0],q[1])
 dot(z[0],z[1],rr(1.45,2.68),'#fff1d7',rr(.74,1))
 }
 }
}
isle(833,470,43,7.7,0)
isle(978,541,80,16,1)
isle(149,591,68,14,2)
isle(340,929,100,27,3)
isle(850,875,130,35,4)
