// Hand-written, local search hints. Each line is a single concept, not an
// instruction to translate text or to attach a persistent alias to a record.
// Keep ambiguous one-letter abbreviations and single Han characters out.
const pairs = `
dry run|trial run=预演|试运行|模拟执行
retention period|retention policy=保留期|保留多久|保存期限|保留策略
artifact=制品|构建产物
newsletter=简报|月刊|通讯刊
typography=排版|字体设计
denoising|noise reduction|denoise=降噪|去噪
image|picture=图片|图像
onboarding=入职|入职培训
offline=离线|脱机
online=在线|联机
backup|back up|back-up=备份
restore|recovery=恢复|还原
rollback|roll back=回滚
snapshot=快照
archive=归档|存档
directory|folder=目录|文件夹
file=文件
path=路径
filename|file name=文件名
format=格式
attachment=附件
download=下载
upload=上传
export=导出
import=导入
sync|synchronize|synchronization=同步
storage=存储
disk=磁盘|硬盘
cloud=云端|云服务
cloud storage=云存储|网盘
local=本地
remote=远程|远端
version=版本
release=发版|发布
deployment|deploy=部署
update=更新
upgrade=升级
installation|install=安装
uninstall=卸载
migration=迁移
configuration|config=配置
settings|setting=设置
default=默认
shortcut|keyboard shortcut|hotkey=快捷键|热键|快捷方式
notification|alert=通知|提醒
permission=权限
authentication=身份验证|认证
login|sign in=登录
logout|sign out=退出登录
account=账号|账户
password=密码|口令
encryption=加密
privacy=隐私
security=安全性|信息安全
access token=访问令牌
api key=接口密钥
signature=签名
certificate=证书
fingerprint=指纹
firewall=防火墙
network=网络
connection|connect=连接
server=服务器|服务端
client=客户端
proxy=代理服务器|代理
domain name|domain=域名
port=端口
address=地址
protocol=协议
request=请求
response=响应
timeout|time out=超时
retry=重试
rate limit|rate limiting=限流|速率限制
cache=缓存
latency|delay=延迟|延时
performance=性能
benchmark=基准测试|跑分
memory usage=内存占用
cpu|processor=处理器
gpu|graphics card=显卡|图形处理器
database=数据库
table=表格
index=索引
query=查询
search=搜索|查找
retrieval|recall=检索|召回
memory|memories=记忆
preference=偏好|首选项|喜好
tag|label=标签
alias|aliases=别名
history=历史|历史记录
session=会话
conversation|chat=对话|聊天
summary=摘要|总结
translation|translate=翻译|译文
assistant=助手
model=模型
prompt=提示词
context=上下文
vector=向量
plugin|extension|plug-in=插件|扩展程序
browser=浏览器
terminal=终端
command=命令
script=脚本
source code=源码|源代码
repository|repo=仓库|代码库
branch=分支
merge=合并
commit=提交
pull request=合并请求
dependency|dependencies=依赖
build=构建
compile|compiler=编译|编译器
test=测试
debug|debugging=调试
error=错误|报错
exception=异常
crash=崩溃|闪退
log=日志
bug=缺陷|故障
issue=问题单
solution=解决方案
documentation|docs=文档
manual|guide=手册|指南
editor=编辑器
interface=界面|接口
dashboard=仪表盘|看板
window=窗口
sidebar=侧边栏|侧栏
button=按钮
menu=菜单
toolbar=工具栏
icon=图标
template=模板
layout=布局
font|typeface=字体|字型
font size=字号|字体大小
line spacing=行距
theme=主题
dark mode|dark theme=深色模式|暗色主题|深色主题|夜间模式
light mode|light theme=浅色模式|浅色主题
color|colour=颜色|色彩
background=背景
resolution=分辨率
display|monitor=显示器
keyboard=键盘
mouse=鼠标
headphones|earphones|earbuds=耳机
loudspeaker|speaker=扬声器|音箱
microphone=麦克风|话筒
audio=音频
video=视频
subtitle=字幕
recording|recordings=录音|录制
battery=电池
charger=充电器
power bank|portable charger=充电宝|移动电源
charging pad=充电板|充电垫
charging=充电
power saving|battery saver=省电|节电
phone|smartphone=手机
laptop|notebook computer=笔记本电脑
computer=电脑|计算机
device=设备
equipment|gear=装备|器材
project=项目
team=团队
task=任务
deadline|due date=截止日期|截止时间
progress=进度
plan=计划
schedule=日程|时间表
calendar=日历
meeting|meetings=会议
minutes of meeting|meeting notes=会议纪要
agenda=议程
email|e-mail=邮件|电子邮件
message=消息
report=报告|报表
feedback=反馈
review=评审|审查
approval=审批|批准
priority=优先级
budget=预算
cost=成本|费用
price=价格|售价
invoice=发票
payment=付款|支付
subscription=订阅
refund=退款
order number=订单号
customer=客户
company|corporation=公司|企业
office=办公室|办公
remote work|work from home=远程办公|居家办公
job=工作|职位
career=职业
interview=面试|访谈
resume=简历
contract=合同
salary=工资|薪资
training=培训|训练
course|class=课程
tutorial=教程
exercise=练习
exam|examination=考试
student=学生
teacher=老师|教师
school=学校
high school=高中
middle school=初中
elementary school|primary school=小学
classmate=同学
campus=校园
university=大学
college=学院
education|educational=教育
learning|study|studying|learn=学习
language=语言
english=英语|英文
chinese=中文|汉语
math|mathematics=数学
science=科学
technology=技术|科技
research=研究|科研
publication=出版物|学术出版
research paper=论文
conference=学术会议|研讨会
library=图书馆
book=图书|书籍
genre=体裁|流派
reading=阅读|读书
novel=小说
fiction=虚构作品
science fiction|sci-fi=科幻
poetry=诗歌
author|writer=作者|作家
story|stories=故事
music=音乐
song=歌曲
album=专辑
concert=音乐会|演唱会
guitar=吉他
piano=钢琴
instrument=乐器
jazz=爵士
classical music=古典音乐
rock music=摇滚乐
movie|film=电影|影片
cinema=影院|电影院
comedy=喜剧
documentary=纪录片
animation=动画
television|tv=电视
series=剧集
game|gaming=游戏
board game=桌游
hobby|hobbies=爱好|兴趣
photography=摄影|拍照
camera=相机|摄像机
photo=照片|相片
lens|lenses=镜头
tripod=三脚架
camera flash=闪光灯
painting|paintings=绘画|油画|画作
design=设计
art=艺术
culture|cultural=文化
museum=博物馆
exhibition=展览
festival=节日|节庆
event=活动|事件
travel|trip=旅行|旅游|出行
vacation|holiday=度假|假期
destination=目的地
tour=游览|游玩
hotel=酒店|宾馆
accommodation|lodging=住宿
hostel=旅舍|青年旅馆
booking|reservation=预订|预约
book a table|reserve a table|book a restaurant=订位|预订餐位|预订餐桌|订桌|订座
flight=航班
airport=机场
airline=航空公司
ticket=票价|车票|门票
luggage|baggage=行李
passport=护照
visa=签证
transportation|transport=交通|运输
railway|railroad=铁路
train station=火车站
train=火车|列车
subway|metro=地铁
bus|buses=公交|巴士
taxi|cab=出租车|打车
bicycle|bike=自行车|单车
car|automobile=汽车|轿车
driving=驾驶|开车
parking=停车
road=道路|公路
route=路线|线路
map=地图
distance=距离
location=地点|地理位置
country|countries=国家
city|cities=城市
town=小镇|城镇
capital city=首都
region=地区|区域
population=人口
island=岛屿
mountain=山脉|高山
river=河流
lake=湖泊
beach=海滩|沙滩
park=公园
forest=森林
garden=花园|菜园
weather=天气
climate=气候
rain=下雨|降雨
temperature=温度|气温
season=季节
spring=春天|春季
summer=夏天|夏季
autumn=秋天|秋季
winter=冬天|冬季
morning=早晨|早上
evening=晚上|傍晚|晚间
bedtime=睡前|就寝
weekend=周末
time zone|timezone=时区
restaurant=餐厅|餐馆
cafe|coffee shop=咖啡馆|咖啡店
food=食物|美食
diet|dietary=饮食
dietary restriction|food restriction=忌口|饮食限制
breakfast=早餐|早饭
lunch=午餐|午饭
dinner|supper=晚餐|晚饭
cooking|cook=烹饪|做饭|做菜
recipe=食谱|菜谱|配方
ingredient=食材|原料
baking|bake=烘焙
cookie|biscuit=饼干|曲奇
flour=面粉
butter=黄油
honey=蜂蜜
garlic=大蒜
taste=味道
shellfish=贝类
shrimp|prawn=虾仁
nut=坚果
peanut butter=花生酱
tofu=豆腐
intolerance|intolerant=不耐受
plant-based|plant based=植物性|植物基
gluten free|gluten-free=无麸质
low fat|low-fat=低脂
cuisine=菜系
sandwich=三明治
sushi=寿司
juice=果汁
black coffee=黑咖啡
iced coffee=冰咖啡
cappuccino=卡布奇诺
milk tea=奶茶
bread=面包
cake=蛋糕
dessert=甜点|甜品
snack=零食|小吃
chocolate=巧克力
fruit=水果
vegetable=蔬菜
salad=沙拉
pasta=意面|意大利面
noodles=面条
rice=米饭|大米
seafood=海鲜|海产
beef=牛肉
chicken=鸡肉
pork=猪肉
vegetarian=素食
vegan=纯素
spicy=辛辣|辣味|吃辣
sugar=糖分|食糖
sugar free|sugar-free|unsweetened=无糖|不加糖
milk=牛奶
dairy=乳制品|奶制品
lactose=乳糖
peanut=花生
drink|beverage=饮料|饮品
coffee=咖啡
coffee beans=咖啡豆
caffeine=咖啡因
espresso=意式浓缩
latte=拿铁
tea=茶叶|喝茶
green tea=绿茶
black tea=红茶
wine=葡萄酒|红酒
beer=啤酒
cocktail=鸡尾酒
mixology=调酒
water=饮用水
allergy|allergies|allergic=过敏
health=健康
medical=医疗|医学
hospital=医院
medicine|medication|drug=药物|药品
sleep=睡眠|睡觉
commute|commuting=通勤
stress=压力
fitness|workout=健身|锻炼
sport=运动|体育
hiking|hike=徒步|远足
camping=露营
running|jogging=跑步|慢跑
swimming=游泳
cycling=骑行
yoga=瑜伽
soccer=足球
basketball=篮球
tennis=网球
swimming pool=泳池|游泳池
shopping=购物
clothing|clothes=衣服|服装
fashion=时尚|穿搭
shoe=鞋子
running shoe=跑鞋
sneaker=运动鞋
jacket=外套|夹克
bag=包袋|背包
gift=礼物
beauty=美容
skin care|skincare=护肤
hair=头发
home=家里|居家
house=房屋|房子
apartment=公寓
bedroom=卧室
living room=客厅|起居室
kitchen=厨房
bathroom=浴室|卫生间
furniture=家具
chair=椅子
cleaning=清洁|打扫
noise=噪音|噪声
quiet=安静
pet=宠物
cat=猫咪|小猫|养猫
dog=狗狗|小狗|养狗
animal=动物
family=家庭|家人
friend=朋友
birthday=生日
wedding=婚礼
children|child|kids=孩子|儿童
parent=家长
mother=母亲|妈妈
father=父亲|爸爸
sister=姐妹
brother=兄弟
neighborhood|neighbourhood=街区
community=社群|社区
organization|organisation=组织|机构
business=商业|业务
industry=行业|产业
market=市场
product=产品
brand=品牌
material=材料|材质
weight=重量|体重
height=高度|身高
width=宽度
length=长度
speed=速度
size=尺寸|大小
capacity=容量
quality=质量|画质
data=数据
dataset=数据集
information=信息
system=系统
environment=环境
energy=能源|能量
electricity=电力
power supply=电源
fuel=燃料
gasoline|petrol=汽油
oil=石油
factory=工厂
machine=机器
engine=引擎|发动机
aircraft|airplane=飞机
vehicle=车辆
traffic=流量|交通状况
building=建筑物|建筑
bridge=桥梁
station=车站|站点
border=边界|边境
area=面积
district=行政区
government=政府
president=总统
law=法律
policy|policies=政策|策略
politics|political=政治
economy|economic=经济
finance|financial=金融|财务
bank=银行
currency=货币
tax=税收
income=收入
trade=贸易
growth=增长
development=发展|开发
military=军事|军队
war=战争
century|centuries=世纪
date=日期
duration=时长|持续时间
average=平均
total=总数|合计
maximum|max=最大值|上限
minimum|min=最小值|下限
theory=理论
method=方法
result=结果
process=过程|进程
effect=影响|效果
production=生产|制作
structure=结构
function=函数|功能
resource=资源
target|goal=目标
channel=通道|频道
article=文章
magazine=杂志
newspaper=报纸
media=媒体
religion=宗教
society=社会
player=球员|玩家
competition=比赛|竞赛
championship=锦标赛
stadium=体育场
award=奖项
nature=自然
species=物种
earth=地球
surface=表面
sound=声音
signal=信号
frequency=频率
chemical|chemistry=化学
disease=疾病
treatment=治疗
patient=患者|病人
doctor|physician=医生
body=身体
blood=血液
muscle=肌肉
brain=大脑
protein=蛋白质
calorie=卡路里|热量
nutrition=营养
gluten=麸质
low sugar=低糖
almond=杏仁
cheese=奶酪|芝士
yogurt=酸奶
pizza=披萨
soup=汤品
oat milk=燕麦奶
decaf|decaffeinated=低咖啡因|脱咖啡因
spice=香料
flavor|flavour=风味|口味
fragrance=香味|香水
sleeping bag=睡袋
suitcase=行李箱
backpack=双肩包
boots=靴子
cotton=棉质|纯棉
leather=皮革
budget friendly|affordable=实惠|平价
lightweight=轻量|轻便
wireless=无线
bluetooth=蓝牙
noise cancellation|noise cancelling=主动降噪
battery life=续航
enlarge|zoom in=放大
zoom out=缩小
reset=重置
reconnect|reconnection=重新连接|重连
screenshot=截图|屏幕截图
screen recording|screen recordings=录屏|屏幕录制
live stream|streaming=直播|推流
playback=回放|播放
preview=预览
capture=捕获|采集
compression=压缩
encoder=编码器
decoder=解码器
bitrate|bit rate=码率|比特率
frame rate|framerate|fps=帧率
volume=音量
mute=静音|静音模式
filter=过滤器|滤镜|筛选
input=输入
output=输出
mode=模式
profile|configuration file=配置文件|个人资料
service=服务
platform=平台
operating system=操作系统
application|app=应用|应用程序
software=软件
hardware=硬件
driver=驱动程序|驱动
module=模块
component=组件
package=软件包
installer=安装包|安装程序
encoding=编码
log file=日志文件
command line|cli=命令行
environment variable=环境变量
code review=代码评审|代码审查
unit test=单元测试
integration test=集成测试
runtime=运行时
framework=框架
container=容器
virtual machine=虚拟机
port forwarding=端口转发
bandwidth=带宽
bug report=错误报告
status=状态
warning=警告
failure|failed=失败
cancellation|cancel=取消
deletion|delete=删除
remove=移除
rename=重命名
replace=替换
save as=另存为
save=保存
copy=复制
paste=粘贴
undo=撤销
redo=重做
enable|turn on|switch on=启用|开启
disable|turn off|switch off=禁用|停用
restart=重启|重新启动
startup|launch=启动
shutdown=关机
shortcut key=快捷按键
license|licence=许可证|授权
screen=屏幕
tab=标签页|选项卡
full screen|fullscreen=全屏
transparency=透明度
contrast=对比度
brightness=亮度
alignment=对齐
header=页眉
footer=页脚
paragraph=段落
spacing=间距
chart=图表
column=栏目|数据列
category|categories=类别|分类
description=描述|说明
detail=详情|细节
link=链接
page=页面
website=网站
feedback form=反馈表
overview=概览|总览
sitcom=情景喜剧
drama=戏剧|剧情片
thriller=惊悚片
fantasy=奇幻
horror|horror movie=恐怖片
mystery=悬疑
romance=浪漫|爱情片
comic book|comic=漫画
audiobook|audio book=有声书
text editor=文本编辑器
virtual reality=虚拟现实
controller=控制器|手柄
video game=电子游戏
console=主机|控制台
multiplayer=多人游戏
single-player|single player=单人游戏
secondhand|second-hand=二手
tablet=平板|平板电脑
earplug=耳塞
workplace=工作场所
motorcycle=摩托车
electric vehicle|electric car=电动车|电动汽车
hiking trail=徒步路线
outdoor=户外
guided tour=导览
vacation rental=度假民宿
housing=住房|住宅
exercise routine=健身计划
workout routine=训练计划
strength training=力量训练
skin=皮肤
cosmetics|makeup=化妆品|彩妆
sunscreen=防晒|防晒霜
shampoo=洗发水|洗发露
dress|dresses=连衣裙|裙子
fabric=面料|布料
heel=鞋跟
shorts=短裤
pants|trousers=裤子
shirt=衬衫
sweater=毛衣
uniform=制服
sleep schedule=作息
nap=午睡|小睡
webcam|web camera=摄像头
headset=耳麦|头戴耳机
playlist=播放列表|歌单
external drive=移动硬盘|外置硬盘
meal=餐食|一餐|用餐
slow cooker=慢炖锅
desk=书桌|办公桌
wardrobe=衣柜
sofa|couch=沙发
lamp=台灯|灯具
lighting=灯光|照明
decoration|decor=装饰
curtain=窗帘
mattress=床垫
balcony=阳台
pillow=枕头
dresser=梳妆台|斗柜
fridge|refrigerator=冰箱
oven=烤箱
washing machine=洗衣机
laundry=洗衣
high speed rail|high-speed rail=高铁
travel insurance=旅行保险
itinerary=行程
sightseeing=观光
hometown=家乡|故乡
warranty=保修
actor|actress=演员
textbook=教科书|教材
pronunciation=发音
vocabulary=词汇
wifi|wi-fi=无线局域网
social media=社交媒体
social network=社交网络
podcast=播客
episode=单集|剧集内容
appointment=预约时间
afternoon=下午
night=夜晚|夜间
sun=太阳
sunlight=阳光
cell=细胞
`.trim();

// Extra lookup vocabulary is kept out of the first-person topic list.
// Otherwise UI verbs and general descriptors can displace the real subject.
const reference = `
alarm clock|alarm=闹钟|闹铃
reminder=提醒事项|备忘
weather forecast=天气预报
temperature forecast=温度预报
contact list=通讯录|联系人列表
text message|sms=短信|短消息
voice message=语音留言|语音消息
unread=未读
missed call=未接来电
traffic jam=堵车|交通堵塞
traffic conditions=路况
train schedule|timetable=时刻表
lights=电灯|灯饰
light bulb=灯泡
bedside lamp=床头灯
tool=工具
utility=实用程序
required=必需|必填
optional=可选
available=可用
unavailable=不可用
error message=错误消息|错误信息
integrity=完整性
corrupted|damaged=损坏
insufficient=不足
limit=限制
range=范围
high definition=高清
transform=变换|转换
bounding box=边界框|边框
projector=投影仪|投影
projection=投屏
windowed|windowed mode=窗口化|窗口模式
drop frame|dropped frames=丢帧
rescale=重新缩放
optimize|optimise|optimization=优化
switch=开关
collection=集合|合集
override=覆盖|覆写
prefix=前缀
suffix=后缀
allow=允许
block=阻止|屏蔽
deny=拒绝
multi-window=多窗口
color space=色彩空间|颜色空间
power management=电源管理
tooltip=工具提示|提示框
confirmation=确认提示
metadata=元数据
real time|real-time=实时
maintenance=维护
reliability=可靠性
stability=稳定性
style=风格|样式
sequence=序列
timeline=时间线|时间轴
preserve=保留
configuration wizard|setup wizard=配置向导|安装向导
peak=峰值
valid=有效
stable=稳定
pinned=固定|已固定
mismatch=不匹配
internal=内部
external=外部
hidden=已隐藏
allowlist|whitelist=白名单
blocklist|blacklist=黑名单
expiration|expiry=过期
sampling=采样
refresh rate=刷新率
stream key=串流密钥|推流码
control=控制
multi-channel=多声道
silence=静默|无声
trust=信任
communication=通信|沟通
permission denied=权限不足|拒绝访问
saturation=饱和度
accelerator=加速器
manufacturer=制造商|厂商
supplier=供应商
productivity=生产力|工作效率
sensitivity=灵敏度
public=公共|公开
private=私人|私有
existing=现有
former=前任|从前
field=领域|字段
program|programme=程序|节目
programming=编程
form=形式|表单
integer=整数
matrix=矩阵
expression=表达式
inequality=不等式
prime number=质数|素数
object=对象|物体
complex=复杂
mathematical=数学的
enrollment|enrolment=入学|招生
scholarship=奖学金
attendance=出席|考勤
resident=居民
nationality=国籍
marriage=婚姻|结婚
ownership=所有权
citizenship=公民身份
civil=民事|公民的
capital punishment=死刑
responsibility=责任|职责
labor|labour=劳动|劳工
laboratory|lab=实验室
union=联盟|联合
association=协会|社团
institute=研究所|研究院
committee=委员会
council=理事会
administration=管理|行政
treaty=条约
agriculture=农业
farm=农场
mining=采矿
rail=轨道交通
coastal=沿海的
roadway=车道
street=街道
avenue=大街
boulevard=大道
canal=运河
tribe=部落
settlement=定居点
republic=共和国
monument=纪念碑
castle=城堡
palace=宫殿
tower=高塔
fort=堡垒
battlefield=战场
victory=胜利
peace=和平
conflict=冲突
assistance|aid=援助|协助
bible=圣经
catholic=天主教
faith=信仰
evolutionary=进化的
diversity=多样性
environmental=环境保护
ecology=生态
habitat=栖息地
offspring=后代
mammal=哺乳动物
dinosaur=恐龙
rainforest=雨林
gorge=峡谷
fossil=化石
expedition=考察|远征
voltage=电压
electric motor=电动机|电机
atmosphere=大气层|气氛
altitude=海拔|高度值
dimensionless=无量纲
computing|computational=计算机技术|计算性
electronic=电子
carrier=载体|运营商
transmission=传输|传播
organ=器官
symptom=症状
prevention=预防
infection=感染
substance=物质
liquid=液体
solid=固体
compound=化合物
factor=因素|因子
trend=趋势
theater|theatre=剧院|剧场
exhibit=展品
playwright=剧作家
orchestra=管弦乐团
composer=作曲家
masterpiece=杰作|代表作
audience=观众|听众
dance=舞蹈|跳舞
baseball=棒球
volleyball=排球
badminton=羽毛球
olympics|olympic games=奥运会
league=联赛
american football=美式足球|橄榄球
coach=教练
score=得分|分数
winner=获胜者|赢家
win|won=赢得|获胜
participant=参与者|参赛者
reference=参考|引用
feature=特征|特色
disadvantage=缺点|劣势
advantage=优点|优势
condition=条件|状况
ability=能力
founding=创立
time period=时间段
date of birth=出生日期
journalist=记者
finding=研究发现
order=订单|顺序
invitation=邀请
change log|changelog=变更日志
daytime=白天
piece=作品
heat=热量值|高温
sunny=晴天
seat=座位
stationery=文具
unusual=异常情况
toolbox=工具箱
postal code|zip code=邮编|邮政编码
select|selection=选择|选中|所选
apply=应用更改|应用设置
apply changes=应用修改
main window=主窗口|主界面
release notes=发布说明|更新日志
check for updates=检查更新
option=选项
property|properties=属性
parameter=参数
value=数值
advanced=高级|进阶
custom|customize|customise=自定义
automatic|automatically|auto=自动
standard=标准
global=全局
general=常规|通用
basic=基本|基础
help=帮助
about page=关于页面
language pack=语言包
accessibility=辅助功能|无障碍
appearance=外观
behavior|behaviour=行为
command palette=命令面板
panel=面板
dialog|dialog box=对话框
title bar=标题栏
status bar=状态栏
taskbar=任务栏
system tray=系统托盘
scroll bar|scrollbar=滚动条
context menu=上下文菜单|右键菜单
drop-down|dropdown=下拉菜单|下拉列表
popup|pop-up=弹窗|弹出窗口
widget=小组件|控件
list=列表
name=名称|名字
title=标题
text=文本|文字
content=内容
note=笔记|备注
comment=评论|注释
line break|newline=换行
wrap text|word wrap=自动换行
highlight=高亮|突出显示
cursor=光标
position=位置
opacity=不透明度
color scheme|colour scheme=配色方案
foreground=前景
palette=调色板
border color=边框颜色
scale|scaling=缩放
resize=调整大小|缩放尺寸
crop|cropping=裁剪
rotation|rotate=旋转
flip=翻转
mirror=镜像
horizontal|horizontally=水平
vertical|vertically=垂直
center|centre=中心|居中
left side=左侧
right side=右侧
top left=左上角
top right=右上角
bottom left=左下角
bottom right=右下角
margin=边距
padding=内边距
offset=偏移
aspect ratio=宽高比|纵横比
pixel=像素
texture=纹理
layer=图层
canvas=画布
scene=场景
transition=过渡|转场
source=来源|信号源
clipboard=剪贴板|剪贴簿
key binding|keybinding=按键绑定|快捷键绑定
key combination=组合键
mouse pointer=鼠标指针
mouse wheel=滚轮
touch screen|touchscreen=触摸屏|触控屏
double click|double-click=双击
drag and drop|drag-and-drop=拖放|拖拽
scroll|scrolling=滚动
focus=焦点|聚焦
navigation=导航
action=操作|动作
open=打开
close=关闭
create=创建|新建
add=添加|新增
insert=插入
edit|editing=编辑
modify|change=修改|更改
confirm=确认|确定
clear=清除|清空
select all=全选
show=显示
hide=隐藏
visible=可见
visibility=可见性
lock=锁定
unlock=解锁
toggle=切换
expand=展开
collapse=折叠|收起
refresh=刷新
reload=重新加载|重载
load|loading=加载|载入
start=开始
stop=停止
pause=暂停
continue=继续
exit|quit=退出
move=移动
move up=上移
move down=下移
duplicate=创建副本
sort=排序
group=分组|群组
split=拆分|分割
join=加入
combine=组合
linkage=联动
share|sharing=共享|分享
disconnect=断开
connected=已连接
not connected=未连接
disconnected=已断开
enabled=已启用
disabled=已禁用
active=活动的|活跃
inactive=未激活|非活动
reset to defaults=恢复默认设置|重置为默认值
factory reset=恢复出厂设置
trash|recycle bin=回收站
read only|read-only=只读
administrator|admin=管理员
username|user name=用户名
authentication code=验证码
two-factor authentication=双重验证
encryption key=加密密钥
hostname|host name=主机名
address bar=地址栏
wireless network=无线网络
reconnect delay=重连延迟
speed limit=限速
web page|webpage=网页
sound card=声卡
audio track=音轨
track=轨道
stereo=立体声
mono=单声道
sample rate|sampling rate=采样率
gain=增益
noise suppression=噪声抑制|噪音抑制
echo cancellation=回声消除
equalizer=均衡器
mixer=混音器
balance=平衡
unmute=取消静音|解除静音
audio monitoring=音频监听
interval=间隔
timer=计时器|定时器
countdown=倒计时
keyframe|key frame=关键帧
codec=编解码器
compression ratio=压缩率
lossless=无损
render|rendering=渲染
buffer=缓冲区|缓冲
overlay=叠加层
replay=重放
broadcast|broadcasting=广播|播出
stream|streaming video=流媒体|串流
hardware acceleration=硬件加速
graphics=图形
desktop=桌面
virtual camera=虚拟摄像机|虚拟摄像头
screen sharing=屏幕共享
full path=完整路径
file extension=扩展名|文件后缀
free space=可用空间
disk space=磁盘空间
hard drive|hard disk=硬盘驱动器
thumbnail=缩略图
checksum=校验和
validation=校验|验证
invalid=无效
missing=缺失|缺少|丢失
not found=未找到|找不到
success|successful=成功
unsupported=不支持
troubleshooting=故障排查|疑难解答
diagnostics=诊断
statistics|stats=统计
preset=预设
workspace=工作区
command prompt=命令提示符
process id=进程号
reinstall=重新安装|重装
compatibility=兼容性
safe mode=安全模式
batch=批量
temporary file=临时文件
portable=便携|便携式
continent=大陆|大洲
ocean=海洋
coast=海岸|沿海
valley=山谷|河谷
desert=沙漠
bay=海湾
waterfall=瀑布
volcano=火山
landscape=风景|景观
natural resource=自然资源
national park=国家公园
county|counties=县城|郡县
province=省份
rural=农村|乡村
urban=城市的|市区
zone=地带|分区
land=土地|陆地
territory=领土|领地
national=国家级|全国
international=国际
world|worldwide=世界|全球
north|northern=北部|北方
south|southern=南部|南方
west|western=西部|西方
east|eastern=东部|东方
meal prep=备餐
interior=室内|内饰
facility|facilities=设施
neighbour|neighbor=邻居
mall=商场|购物中心
shop|store=商店|店铺
supermarket=超市
bakery=面包店
pharmacy=药店
train ticket=火车票
bus stop=公交站|巴士站
bus station=汽车站
round trip=往返
one way|one-way=单程
return ticket=返程票
boarding pass=登机牌
baggage claim=行李提取
attraction=景点
cash=现金
receipt=收据|小票
cashier=收银员
credit card=信用卡
debit card=借记卡
discount=折扣|优惠
shipping=配送|运费
delivery=送货|快递
repair=维修|修理
rent=租金|租房
expense=开支
investment=投资
loan=贷款
insurance=保险
advertising|advertisement=广告
demand=需求
supply=供应
distribution=分布|分配
export trade=出口贸易
trade union=工会
founder=创始人
manager=经理|管理者
employee|worker=员工|工人
employer=雇主
colleague|coworker|co-worker=同事
designer=设计师
programmer|developer=程序员|开发者
scientist=科学家
engineer=工程师
artist=艺术家|画家
director=导演|主管
singer=歌手
musician=音乐家
member=成员
leader=领导人|负责人
professional=专业
experience=经验|经历
application form=申请表
education level=学历
degree=学位|程度
professor=教授
department=部门|院系
graduate|graduation=毕业
homework=作业
dictionary=词典|字典
word=单词|词语
sentence=句子
grammar=语法
knowledge=知识
literature=文学|文献
telephone=电话
email address=邮箱地址|电子邮件地址
internet=互联网|因特网
television show=电视节目
news=新闻
radio=广播电台|收音机
entertainment=娱乐
competition result=比赛结果
team member=队员
adventure=冒险
volunteer=志愿者
club=俱乐部
motivation=动力|动机
inspiration=灵感
priority order=优先顺序
choice=选择项
sleep quality=睡眠质量
relaxation|relax=放松
habit=习惯
happiness=幸福|快乐
surprise=惊喜|惊讶
relationship=关系
identity=身份
personality=性格|个性
classroom=教室
student loan=助学贷款
childhood=童年
youth=青年|年轻人
adult=成人|成年人
woman|women=女性|女人
man|men=男性|男人
people=人们|人民
baby|babies=婴儿|宝宝
grandmother|grandma=祖母|奶奶|外婆
grandfather|grandpa=祖父|爷爷|外公
grandparent=祖父母
husband=丈夫|老公
wife|wives=妻子|老婆
daughter=女儿
son=儿子
boy=男孩
girl=女孩
boyfriend=男朋友|男友
girlfriend=女朋友|女友
meeting room=会议室
noon=中午
midnight=午夜|半夜
today=今天
yesterday=昨天
tomorrow=明天
tonight=今晚
weekday=工作日
every day|daily=每天|每日
every week|weekly=每周
every month|monthly=每月
every year|yearly|annual=每年|年度
hour=小时
minute=分钟
period=时期|期间
decade=十年
ancient=古代|古老
modern=现代
tradition|traditional=传统|传统习俗
age=年龄
birth|born=出生
death|died=死亡|去世
first=第一|最早
last year=去年
last month=上个月
last week=上周
original|originally=原始|最初
current|currently=当前|目前
future=未来
before=之前|以前
full name=全名
type|kind=类型|种类
example=例子|示例
part=部分
difference=差异|区别
reason|cause=原因|起因
purpose=目的|用途
importance=重要性
increase|increased=增加|上升
percent|percentage=百分比|比例
majority=多数|大多数
minority=少数
largest|biggest=最大
smallest=最小
highest=最高
lowest=最低
more than=超过|多于
less than=少于|低于
at least=至少
quantity=数目|总量
measurement=测量
unit=单位
level=等级|级别
lawyer=律师
judge=法官
court=法院|法庭
police=警察
prison=监狱
crime=犯罪|罪行
rule=规则|规定
authority=权力|当局
civil rights=公民权利
human rights=人权
population density=人口密度
citizen=公民|市民
election=选举
democracy=民主
parliament=议会|国会
minister=部长
prime minister=总理|首相
political party=政党
state government=州政府
federal=联邦
empire=帝国
kingdom=王国
king=国王
queen=女王|王后
royal=皇家|王室
dynasty=王朝
emperor=皇帝
army=陆军
battle=战役|战斗
revolution=革命
independence=独立
colony=殖民地
exploration=探索|探险
discovery|discovered=发现
invention|invented=发明
creation|created=创造|创作
foundation|established|founded=成立|建立
construction|built=建造|建设
architecture=建筑风格|架构
temple=寺庙
church=教堂|教会
christianity|christian=基督教|基督徒
islam|islamic=伊斯兰
buddhism|buddhist=佛教
philosophy=哲学
natural disaster=自然灾害
accident=事故
danger=危险
risk=风险
space=空间|太空
universe=宇宙
planet=行星|星球
moon=月球|月亮
star=恒星|星星
light=光线|光照
oxygen=氧气
air=空气
pressure=压强
wind=风力|刮风
cloudy=阴天|多云
snow=下雪|降雪
storm=风暴
rainfall=降水量
flood=洪水
earthquake=地震
fire=火灾|火焰
rock=岩石
soil=土壤
wood=木材|木质
steel=钢铁
metal=金属
gold=黄金|金牌
silver=白银|银牌
coal=煤炭
gas=气体|燃气
solar energy=太阳能
nuclear=核能|核电
pollution=污染
waste=废物|垃圾
recycling=回收
plant=植物
tree=树木
flower=花朵|鲜花
bird=鸟类
fish=鱼类
horse=马匹
wildlife=野生动物
insect=昆虫
evolution=进化|演变
organism=生物
human=人类
virus=病毒
bone=骨骼|骨头
heart=心脏
eye=眼睛
head=头部
hand=手部
pain=疼痛
surgery=手术
nurse=护士
vaccine=疫苗
diet plan=饮食计划
health care|healthcare=医疗保健
physics=物理学
biology=生物学
engineering=工程
computer science=计算机科学
experiment=实验
evidence=证据
analysis=分析
sample=样本
force=力量|作用力
gravity=重力|引力
speed of sound=声速
motion=运动状态
density=密度
direction=方向
shape=形状
circle=圆形
triangle=三角形
angle=角度
dimension=维度
point=要点|积分
wave=波动|波浪
particle=粒子
atom=原子
electric=电动|电气
electric current=电流
electric field=电场
magnetic field=磁场
equation=方程
formula=公式
constant=常数
variable=变量
algorithm=算法
code=代码
calculation=计算
complexity=复杂度
definition|defined=定义
symbol=符号
meaning=含义|意思
known as|called|named=称为|叫做
written|wrote=写作|撰写
published=出版|发表于
became=成为
began|started=开始于
ended=结束
contained|contains|include|includes=包含|包括
consist of|consists of=组成|构成
obtained|received=获得|收到
used for=用于
`.trim();

// Keep geographical qualifiers even in a partial match.
const places = `
asia|asian=亚洲
europe|european=欧洲
africa|african=非洲
north america=北美|北美洲
south america=南美|南美洲
oceania=大洋洲
antarctica=南极洲
arctic=北极
middle east=中东
latin america=拉丁美洲|拉美
united states|usa|american=美国
united kingdom|britain|british|uk=英国
england=英格兰
scotland|scottish=苏格兰
wales|welsh=威尔士
ireland|irish=爱尔兰
canada|canadian=加拿大
france|french=法国|法语
germany|german=德国|德语
spain|spanish=西班牙|西班牙语
portugal=葡萄牙
italy|italian=意大利|意大利语
netherlands|dutch=荷兰|荷兰语
sweden|swedish=瑞典
austria|austrian=奥地利
norway|norwegian=挪威
finland|finnish=芬兰
poland=波兰
greece|greek=希腊|希腊语
switzerland|swiss=瑞士
belgium|belgian=比利时
denmark|danish=丹麦
russia|russian=俄罗斯|俄语
ukraine|ukrainian=乌克兰
china=中国
japan|japanese=日本|日语
korea|korean=韩国|韩语
india|indian=印度
pakistan=巴基斯坦
indonesia=印度尼西亚|印尼
malaysia=马来西亚
singapore=新加坡
thailand|thai=泰国|泰语
vietnam|vietnamese=越南
philippines=菲律宾
australia|australian=澳大利亚|澳洲
new zealand=新西兰
brazil|brazilian=巴西
argentina=阿根廷
chile=智利
mexico|mexican=墨西哥
egypt|egyptian=埃及
south africa=南非
nigeria=尼日利亚
kenya=肯尼亚
pacific ocean=太平洋
atlantic ocean=大西洋
indian ocean=印度洋
united nations=联合国
european union|eu=欧盟|欧洲联盟
`.trim();

// Related terms are weaker than equivalents and require a personal query and
// a user-authored cue. They never imply a translation or a preference on their own.
const themes = `
camera lens tripod flash photography photographer photo portrait landscape zoom mirrorless
hotel motel hostel lodging accommodation resort airbnb amenities balcony hospitality check-in
travel trip vacation itinerary sightseeing tour tourist transport transit subway flight destination
book reading read novel fiction nonfiction author literature audiobook bookstore page-turner comic mystery fantasy sci-fi
film movie watch comedy documentary cinema netflix series show shows sitcom horror thriller drama fantasy sci-fi crime anime romance genre
television tv show shows episode series streaming documentary comedy drama reality fantasy crime sci-fi genre watching
music guitar bass piano song playlist concert album band rock jazz classical pop blues
game gaming console multiplayer rpg strategy gameplay puzzle playstation xbox nintendo
kitchen countertop sink faucet utensil cabinet stove oven appliance fridge dishwasher
厨房 台面 水槽 水龙头 厨具 橱柜 烤箱 冰箱 洗碗机
cooking cook meal dinner recipe ingredient vegan vegetarian dairy gluten dietary allergy diet vegetables garden kitchen
bake baking cake cookie sugar flour ingredient bread pastry dessert oven
coffee espresso latte creamer caffeine cappuccino decaf sugar milk
restaurant dining cuisine dish food foods diet vegan vegetarian dietary allergy allergic peanut dairy gluten seafood spicy lunch dinner meal menu
exercise gym workout workout_routine running yoga fitness sport training cardio swimming muscle weight walking working_out equipment
clothes clothing dress dresses jacket wear wearing fashion outfit fabric cotton synthetic style jeans shirt footwear
conference publication researcher research academic field journal paper
culture cultural festival event exhibition museum gallery art
education study studying learn learning educational course tutorial lesson class lecture reading visual teaching student resource exam
transportation bus train subway ticket station transit commute flight car travel
computer laptop keyboard desktop display monitor processor software technology device hardware gadget tablet electronics privacy touchscreen button screen ecosystem compatibility
snack nutrition protein food vegan diet dairy milk peanut gluten allergy allergic sugar seafood supplement
drink beverage coffee tea soda juice water milk caffeine
city town urban neighborhood neighbourhood rural population housing noise climate weather relocating
energy caffeine coffee tea sleep nutrition stress
electric_vehicle electric_car car vehicle fuel mileage engine automatic hybrid gasoline electric driving diesel
activity activities adventure outdoor hiking walking swimming running cycling sport fitness sightseeing
housing apartment home location noise quiet living neighborhood garden
diet dietary food allergy allergic sugar milk peanut almond nut gluten dairy vegan vegetarian intolerant
cafe coffeehouse breakfast pastry espresso brunch
furniture sofa chair table desk dresser decor wood decoration lighting interior upholstery
battery_life battery power_bank charger charging charging_pad power_saving battery_saver
续航 电池 充电宝 移动电源 充电 充电器 充电板 省电 节电
phone smartphone tablet android mobile device gadget iphone keyboard touchscreen screen compatibility
evening bedtime before_bed wind_down winding_down unwind sleep nighttime
晚上 晚间 傍晚 睡前 就寝 睡觉 入睡 作息 夜里
morning breakfast sunrise wake_up alarm early
早上 早晨 早起 闹钟 早餐 起床 清晨
cocktail mixology bartender gin rum whiskey vodka mocktail
鸡尾酒 调酒 威士忌 伏特加
painting paintings paint canvas brush painter drawing watercolor acrylic artwork
high_school classmate campus graduation alumni reunion
高中 同学 校园 毕业 同学会
bicycle bike cycling ride cyclist pedal brakes helmet
自行车 单车 骑行 骑车 头盔 骑行服
camping tent camper hiking trail mountain gear backpack
concert performance stage theatre theater musical play festival
driving car vehicle engine parking fuel drive automatic electric
headphones earbuds music wireless bluetooth audio sound noise
pet puppy dog kitten cat shelter adopt veterinary breed fur animal
sport basketball football baseball tennis soccer team running swimming hiking cycling
skin skincare beauty makeup cosmetics shampoo perfume fragrance hair sunscreen serum lotion deodorant facial moisturizer synthetic cruelty-free
health sleep stress meditation fitness diet exercise anxiety habit nutrition
job work career office remote commuting colleague coworker workplace workspace
home apartment house kitchen furniture decor interior
theme dark light appearance wallpaper interface
transport commute commuting subway train bus rail metro
budget spending payment price affordable expense income saving financial bills money fund cost
recipe ingredient cook nutrition meal protein vegetable fruit
online_course textbook study lecture podcast video resource material guide article tutorial learning
equipment weights dumbbells machine treadmill resistance gym fitness class membership strength training
hiking backpack trail mountain trekking tent campsite camping boots outdoor water bottle map
workstation workspace workplace job office desk remote hybrid commute schedule hours productivity
footwear shoe sneaker boot shoes heel sandal sole leather running comfort
wardrobe style suit skirt shirt outfit wear clothing clothes material fabric wool cotton
accommodation hotel stay room hostel motel booking resort lodging bed pool amenities guesthouse
car automobile vehicle gas gasoline diesel fuel maintenance safety electric driving engine sedan
motorcycle motorbike helmet riding leather jacket boots gloves safety
tablet laptop computer device mobile keyboard screen touch display touchscreen physical battery storage privacy
electronics gadget technology hardware device smartphone phone battery charger software compatibility warranty
headset earbuds earphones headphone headphones audio wireless wired bluetooth microphone noise sound
transportation transport service bus travel train rental taxi flight rideshare drive transit
destination vacation sightseeing place travel city tour local train ticket public_transport
meditation relaxation rest sleep stress anxiety mindfulness exercise breathing calm energy mental
garden gardening plants outdoor space yard flower vegetable soil seed growing
reading reader book audiobook literature novel author fiction library chapter character genre
pet dog cat allergy allergic animal adoption breed fur shelter puppy kitten
food nutrition dietary ingredient restaurant vegan vegetarian allergy dairy gluten nut seafood
haircare hair skincare fragrance cosmetics scent perfume sensitive product oil
jog jogging run running shoes walking outdoors workout training sports
workplace environment office position career interview employer work job employment
交通 通勤 地铁 公交 火车 自行车 打车 高铁
主题 外观 配色 深色 暗色 夜间 亮色 浅色 壁纸
摄影 相机 镜头 三脚架 拍照 闪光灯
酒店 住宿 宾馆 民宿 旅馆
旅行 旅游 行程 出行 景点 度假
电影 影片 观影 喜剧 纪录片 追剧 动作片 恐怖片 科幻 悬疑
音乐 歌曲 专辑 歌单 演唱会 乐队 古典 爵士 摇滚
图书 书籍 阅读 读书 小说 作者
忌口 饮食限制 过敏 不耐受 海鲜 花生 坚果 杏仁 乳糖 乳制品 牛奶 鸡蛋 小麦
饮食 晚饭 晚餐 做饭 食谱 食材 菜谱 忌口 素食 过敏 海鲜
烘焙 蛋糕 面包 饼干 曲奇 甜品 面粉 砂糖 红糖 糖粉 黄油
咖啡 拿铁 浓缩 美式 卡布奇诺
餐馆 餐厅 餐饮 美食 素食 吃饭 海鲜 过敏 忌口 口味
运动 健身 瑜伽 训练 跑步 游泳 骑行 篮球 羽毛球 足球 网球 徒步 户外
衣服 穿搭 外套 服装 夹克 布料 纯棉 款式 面料
鞋子 跑鞋 运动鞋 皮鞋 帆布鞋 短靴 靴子
宠物 猫咪 狗狗 养猫 养狗
茶叶 喝茶 绿茶 红茶 乌龙茶 花茶 普洱 白茶 抹茶 茉莉花茶
饮料 饮品 咖啡 奶茶 果汁 汽水 绿茶 红茶 拿铁 牛奶
耳机 蓝牙 无线 音乐 音质 降噪
学习 课程 教程 培训 教材 阅读 网课 课堂
露营 徒步 帐篷 户外 背包
家居 家具 沙发 装修 房间 木质
游戏 主机 手柄 桌游 策略
电脑 键盘 鼠标 显卡 处理器 笔记本
汽车 驾驶 轿车 车辆 电车 油耗
美术 绘画 艺术 画展 博物馆 展览
食物 忌口 过敏 海鲜 花生 坚果 杏仁 牛奶 乳糖 乳制品 素食 麸质 鸡蛋 小麦
护肤 皮肤 化妆品 香水 香味 防晒 洗发水
游戏机 游戏 主机 控制器 手柄 单人游戏 多人游戏
城市 住房 住宅 公寓 噪音 气候 环境
`.trim();

const english = /^[a-z]/;

// Keep common verbs and mass nouns out of regular plural expansion.
const unchanged = new Set(("offline online local remote dark light automatic electric wireless audio mobile visual " +
  "work read play watch learn write listen drive wear cook travel try eat new sugar milk caffeine " +
  "decaf health wifi gender gluten software hardware media jazz classical rock pop stress decor yoga weight fiction " +
  "nonfiction literature research music technology education style vegetarian vegan spicy hospitality " +
  "air wood water flour butter dairy dietary allergic lactose wind sleep bread tea pork makeup " +
  "noise sweat unwinding down cutting dry free outdoor alone single bluetooth " +
  "heavy heat weather urban rural fresh raw synthetic cotton wool leather silk housing " +
  "sensitive skin cheap sustainable supplemental educational hiking morning personal daily alumni").split(" "));

// Limit English lookups to whole words. In particular "port" in "export" and "car" in "card" cannot hit.
function forms(term) {
  const word = term.split(" ").at(-1);
  if (!english.test(term) || word.length < 3 || unchanged.has(word) || /(?:s|ed|ing|ware|phy|[0-9])$/.test(word)) return [term];
  const plural = /[^aeiou]y$/.test(word) ? term.slice(0, -1) + "ies"
    : /(?:sh|ch|x)$/.test(word) ? term + "es" : term + "s";
  return [term, plural];
}

// Resolve inflected verbs only inside a phrase, after exact vocabulary
// lookup. Do not generate new index tokens or eagerly enumerate verb forms.
const ACTIONS = new Set((
  "add adjust align allow apply archive assign block capture change check clear close collapse combine " +
  "compile configure connect continue convert copy create crop delete disable disconnect display download " +
  "drop edit enable encode encrypt enter expand export filter hide import increase install launch load " +
  "lock merge monitor move mute open optimize pause play preview publish reconnect record refresh remove " +
  "rename replace restart restore rotate save scale select share show start stop stream switch synchronize " +
  "test transfer transform translate turn uninstall unlock update upgrade upload verify view watch"
).split(" "));
function actionEntry(token, keys) {
  if (!/(?:ed|ing)$/.test(token)) return;
  const stem = token.replace(/(?:ed|ing)$/, "");
  const base = [stem, stem + "e", stem.replace(/i$/, "y"), stem.replace(/([pt])\1$/, "$1")]
    .find(word => ACTIONS.has(word) && keys.has(word));
  return base && keys.get(base).find(x => x.value === base);
}

// Search for the wording used by status messages, too. These spellings
// are output-only. They do not turn an isolated suffix into a command.
export function statusForms(words) {
  const extra = [];
  for (const term of words) {
    if (!ACTIONS.has(term)) continue;
    const root = /^(?:stop|drop)$/.test(term) ? term + "p" : term.replace(/e$/, "");
    if (term === "hide") extra.push("hidden", "hid");
    else if (term === "show") extra.push("shown");
    else extra.push(/[^aeiou]y$/.test(term) ? term.slice(0, -1) + "ied" : root + "ed");
    extra.push(root + "ing");
  }
  return [...words, ...extra];
}

let index;
function vocabulary() {
  if (index) return index;
  const keys = new Map(), related = new Map();
  for (const table of [pairs, reference, places]) for (const line of table.split("\n")) {
    const [en, zh] = line.split("=").map(part => part.split("|"));
    const spellings = table === places ? en : en.flatMap(forms);
    // A hyphen and a space share an FTS key. Keep both surface forms for
    // the whole-phrase recheck and exact offsets, e.g. "power-bank".
    const variants = [...spellings, ...spellings.filter(x => x.includes(" ")).map(x => x.replaceAll(" ", "-"))];
    const group = { en: [...new Set(variants)], zh, extended: table !== pairs, place: table === places };
    for (const value of [...group.en, ...group.zh]) {
      const head = english.test(value) ? value.split(/[ -]/)[0] : value.slice(0, 2);
      if (!keys.has(head)) keys.set(head, []);
      keys.get(head).push({ value, group });
    }
  }
  for (const options of keys.values()) options.sort((a, b) => b.value.length - a.value.length);
  for (const line of themes.split("\n")) {
    const family = line.split(" ").map(word => word.replaceAll("_", " "));
    for (const word of family.flatMap(forms)) if (!related.has(word)) related.set(word, family);
  }
  index = { keys, related };
  return index;
}

export function concepts(text, personal = false) {
  const { keys } = vocabulary();
  const hits = [];
  const words = /[a-z0-9_]+|[\u3400-\u9fff]/g;
  let token;
  while ((token = words.exec(text))) {
    const at = token.index, east = !english.test(token[0]);
    const head = east ? text.slice(at, at + 2) : token[0];
    let entry = keys.get(head)?.find(({ value, group }) => !(personal && group.extended) && text.startsWith(value, at) &&
      (east || !/[a-z0-9_]/.test(text[at + value.length] || "")));
    if (!entry && !east && !personal && text.includes(" ")) {
      const verb = actionEntry(head, keys);
      if (verb) entry = { value: head, group: verb.group };
    }
    if (!entry) continue;
    words.lastIndex = at + entry.value.length;
    const { group, value } = entry;
    const local = east ? group.zh : group.en.includes(value) ? group.en : [value, ...group.en];
    hits.push({ at, value, group, local, other: east ? group.en : group.zh });
  }
  return hits;
}

export function relatedTerms(words) {
  const { related } = vocabulary();
  const families = new Set(words.map(w => related.get(w)).filter(Boolean));
  // Spend the fixed budget on topics before plural variants. Include
  // terms from each subject instead of exhausting it on the first one.
  const selected = [...families].slice(0, 3);
  const out = new Set();
  for (let i = 0; i < 21 && out.size < 21; i++) {
    let done = true;
    for (const group of selected) {
      if (i >= group.length) continue;
      done = false;
      if (!words.includes(group[i])) out.add(group[i]);
    }
    if (done) break;
  }
  return [...new Set([...out, ...[...out].flatMap(forms)])].slice(0, 21);
}

// Distinct surface forms still use the original exact-word matcher.
// Interleave the families rather than exhausting the budget on one topic.
export function topicForms(topics, claimed) {
  const { related } = vocabulary();
  const families = [...new Set(topics.map(w => related.get(w)).filter(Boolean))].slice(0, 3);
  const terms = new Set();
  for (let i = 0; i < 24; i++) for (const family of families) {
    if (!family[i]) continue;
    for (const term of forms(family[i])) if (!claimed.has(term)) terms.add(term);
  }
  return [...terms].slice(0, 24);
}

// A local topic can have a useful equivalent even when the root has no
// theme in the target language. Expand only one hop from known equivalents.
export function equivalents(terms) {
  const out = new Set();
  for (const word of terms) {
    const first = concepts(word)[0];
    if (first?.value === word) for (const label of first.other) out.add(label);
    if (out.size >= 16) break;
  }
  return [...out].slice(0, 16);
}

// Only for requests for personal suggestions. These are reasons why an
// object or activity might be useful or unsuitable, never synonyms. The
// short supplementary query has room for at most one set of constraints.
const practical = [
  [/\b(?:shoes?|trainers?|sneakers?|boots?|sandals?|footwear|heels?)\b|买鞋|挑鞋|选鞋|穿鞋|鞋子|[双种款只的么]鞋|运动鞋|跑鞋|靴子/,
    "feet toes blisters arches insoles heel ankles foot", "脚宽 脚背 磨脚 脚趾 脚底 宽脚 脚后跟 足弓 鞋垫 脚踝"],
  [/\b(?:chairs?|seating|sofas?|couches)\b|椅子|座椅|靠椅|办公椅|电脑椅|沙发/,
    "lumbar backache posture sitting spine cushion back_pain lower_back", "久坐 坐久 腰疼 腰痛 后背 腰椎 靠背 坐垫 身高"],
  [/\b(?:pillows?|mattress(?:es)?|beds?)\b|枕头|枕芯|床垫|买床|换床|张床/,
    "neck sleep sleeper back_pain spine sleeping stiffness neck_pain", "侧睡 仰睡 俯睡 睡姿 腰背 颈椎 脖子 睡醒 肩膀 软硬"],
  [/\b(?:headphones?|earphones?|earbuds?|headsets?)\b|耳机|耳塞/,
    "ears ear hearing bass treble noise_cancelling volume tinnitus", "耳朵 耳道 耳廓 夹头 佩戴 降噪 噪音 低音 隔音 听力"],
  [/\b(?:monitors?|displays?|screens?|lighting|lamps?)\b|显示器|屏幕|台灯|照明|灯光/,
    "glare brightness eyes eyesight flicker eyestrain sunlight contrast", "反光 亮度 眼睛 护眼 频闪 刺眼 眩光 视力 光线"],
  [/\b(?:laptops?|notebooks?|tablets?|smartphones?)\b|笔记本电脑|手提电脑|台式机|平板|手机|电脑/,
    "battery charging keyboard portability screen charger touchpad touchscreen", "续航 电池 充电 插座 便携 重量 键盘 轻薄 屏幕"],
  [/\b(?:pets?|cats?|dogs?|kittens?|pupp(?:y|ies))\b|宠物|养猫|养狗|猫咪|小狗|领养/,
    "fur dander allergies sneezing allergic shedding vet breed", "猫毛 狗毛 毛发 掉毛 喷嚏 过敏 兽医 领养"],
  [/\b(?:skincare|skin care|cosmetics?|moisturi[sz]ers?|cleansers?|lotions?|shampoos?|hair (?:masks?|conditioners?|care|products?))\b|护肤|皮肤护理|乳液|面霜|洁面|化妆品|护发|洗发|发膜/,
    "fragrance fragrances scented rash ingredients irritation fragrance-free eczema redness", "香精 泛红 皮疹 香料 成分 发红 刺激 干燥 油皮 干皮"],
  [/\b(?:plants?|garden(?:ing)?|houseplants?|flowers?)\b|盆栽|植物|养花|园艺|种花/,
    "sunlight daylight balcony shade soil watering windowsill backyard", "采光 阳光 日照 阳台 阴凉 浇水 土壤 窗台 潮湿"],
  [/\b(?:workouts?|exercises?|fitness|running|sports?|hiking)\b|锻炼|健身|训练|运动(?!鞋)|跑步|徒步/,
    "injury knee knees joints endurance ankle impact stamina", "受伤 膝盖 关节 疼痛 腰伤 扭伤 体力 耐力 心率"],
  [/\b(?:hotels?|hostels?|accommodation|lodging|motels?)\b|酒店|旅馆|住宿|宾馆|民宿/,
    "sleeper noise elevator accessibility stairs kitchenette soundproofing snoring", "噪音 隔音 睡眠 浅眠 吵醒 电梯 无障碍 楼梯 停车"],
  [/\b(?:novels?|books?|audiobooks?|fiction|literature)\b(?! (?:an?|the|my)\b)|读书|阅读|本书|看书|读什么书|小说/,
    "genre author fiction detective mystery mysteries fantasy biographies", "题材 推理 悬疑 科幻 小说 文学 散文 传记 作者"],
  [/\b(?:cars?|vehicles?|automobiles?|suvs?)\b|换车|买车|选车|汽车|轿车|辆车|款车/,
    "parking garage fuel mileage charging trunk seats driveway", "车位 停车 车库 充电 油耗 油费 里程 续航 后备箱"],
  [/\b(?:luggage|suitcases?|backpacks?|baggage)\b|行李箱|旅行箱|拉杆箱|背包/,
    "luggage baggage airlines carry-on weight cabin flights fly packing", "行李 随身 托运 登机 飞机 容量 负重 出差 轻便"],
  [/\b(?:commute|commuting|transportation|transit)\b|通勤|上下班|上班出行/,
    "cycle cycling train parking ride traffic station walking route", "骑行 骑车 公交 地铁 堵车 步行 换乘 停车 路程"],
  [/\b(?:cookware|pans?|pots?|cookers?|ovens?)\b|炊具|锅具|煎锅|炒锅|电饭锅|烤箱/,
    "induction stove kitchen gas capacity dishwasher space cleaning", "电磁炉 燃气 厨房 灶台 洗碗机 空间 容量 清洗"],
  [/\b(?:guitars?|pianos?|instruments?)\b|吉他|钢琴|键盘乐器|乐器/,
    "acoustic volume neighbors practice noise fingers lessons tone", "手指 练习 噪音 扰民 邻居 音色 音量 空间"],
  [/\b(?:cameras?|photography|lenses)\b|相机|镜头|摄影|拍照/,
    "portraits zoom exposure landscape light weight lens shooting", "人像 夜景 风景 焦距 防抖 抓拍 画质 光圈"],
];

export function practicalTerms(text) {
  const selected = practical.find(([pattern]) => pattern.test(text));
  return selected ? selected.slice(1).join(" ").split(" ").map(t => t.replaceAll("_", " ")) : [];
}
