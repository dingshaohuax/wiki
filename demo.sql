-- 仅供本地演示，先执行 backend/internal/library/schema.sql 并确认知识库没有内容。
-- 此脚本只导入示例数据。加密块建表和旧站升级见 deploy/README.md。
BEGIN;

LOCK TABLE wiki.categories, wiki.books, wiki.documents IN SHARE ROW EXCLUSIVE MODE;
DO $guard$
BEGIN
    IF EXISTS (SELECT 1 FROM wiki.categories)
        OR EXISTS (SELECT 1 FROM wiki.books)
        OR EXISTS (SELECT 1 FROM wiki.documents) THEN
        RAISE EXCEPTION '知识库已有内容，已取消导入示例';
    END IF;
END;
$guard$;

-- 未配置站长时也能在只读站点浏览示例。
INSERT INTO wiki.users (id, is_admin, username, email) VALUES (1, true, 'owner', '') ON CONFLICT (id) DO NOTHING;

INSERT INTO wiki.categories (user_id, name, description, cover) VALUES
    (1, '前端开发', '浏览器里的交互、组件与界面细节', 'https://file-hub.dingshaohua.com/wiki/covers/vue.svg'),
    (1, '后端开发', '服务端编程、数据建模与查询', 'https://file-hub.dingshaohua.com/wiki/covers/go.svg'),
    (1, '运维部署', '从本地构建到服务上线', 'https://file-hub.dingshaohua.com/wiki/covers/docker.svg'),
    (1, '生活随笔', '留心日常，记录值得再试一次的小事', 'https://file-hub.dingshaohua.com/wiki/covers/coffee.svg'),
    (1, '旅行游记', '山间小径与城市散步的路线笔记', 'https://file-hub.dingshaohua.com/wiki/covers/alps.svg');

INSERT INTO wiki.books (user_id, category_id, title, description, cover, path, visible, position)
SELECT c.user_id, c.id, b.title, b.description, 'https://file-hub.dingshaohua.com/wiki/covers/' || b.slug || '.svg', b.slug, true, b.pos
FROM (VALUES
    ('前端开发', 10, 'vue', 'Vue 3 实战指南', '从一张交互书单开始，掌握响应式数据、计算属性与组件通信'),
    ('前端开发', 20, 'react', 'React 开发笔记', '用常见的界面问题理解列表渲染、状态更新与组件复用'),
    ('后端开发', 30, 'go', 'Go 语言入门', '从一个命令行程序出发，练习函数、错误处理与资源管理'),
    ('后端开发', 40, 'postgres', 'PostgreSQL 手册', '结合手册和文档的真实表结构，练习查询、关联与索引分析'),
    ('运维部署', 50, 'docker', 'Docker 部署指南', '用一个小服务串起镜像构建、端口映射与运行日志'),
    ('生活随笔', 60, 'coffee', '手冲咖啡笔记', '从称量到品尝，记录一杯可以复现的咖啡和每次调整'),
    ('旅行游记', 70, 'alps', '山野徒步日记', '把山路上的光线、声音和地形整理成一本自然观察手记'),
    ('旅行游记', 80, 'kyoto', '京都漫游指南', '沿着鸭川和街巷慢慢走，寻找适合停留与拍照的角落')
) AS b(category, pos, slug, title, description)
JOIN wiki.categories c ON c.name = b.category
ORDER BY b.pos;

-- 示例由 psql 直接写入，首屏以纯文本安全展示 Markdown。
INSERT INTO wiki.documents (user_id, book_id, position, title, content, html)
SELECT b.user_id, b.id, d.pos, d.title, d.content,
    '<pre>' || replace(replace(replace(d.content, '&', '&amp;'), '<', '&lt;'), '>', '&gt;') || '</pre>'
FROM (VALUES
('vue', 10, '从一张可搜索的书单开始', $md$打开书单，输入「山」，只留下《山茶文具店》。清空搜索框，三本书都应该回来。这个小交互很适合用来理解 Vue 3 的响应式系统。

## 哪些数据需要记住

页面上虽然显示了三样东西，真正需要保存的只有原始书单和关键词。搜索结果可以随时从它们算出来。

| 数据 | 变化时机 | 在组件中的写法 |
| --- | --- | --- |
| 原始书单 | 这个例子里保持不变 | `const` |
| 搜索关键词 | 每次输入 | `ref` |
| 当前结果 | 关键词变化时重新计算 | `computed` |

## 写出第一个组件

把下面的代码放进 Vue 3 项目的 `App.vue`，保存后就能试着搜索。

```vue
<script setup>
import { computed, ref } from 'vue'

const books = [
  { id: 1, title: '山茶文具店' },
  { id: 2, title: '小森林' },
  { id: 3, title: '海边的卡夫卡' },
]
const query = ref('')
const results = computed(() => {
  const word = query.value.trim()
  return books.filter(book => book.title.includes(word))
})
</script>

<template>
  <label>搜索书名 <input v-model="query" type="search"></label>
  <ul v-if="results.length">
    <li v-for="book in results" :key="book.id">{{ book.title }}</li>
  </ul>
  <p v-else>没有找到这本书，换个关键词试试。</p>
</template>
```

### 输入后发生了什么

`v-model` 把输入框的内容写回 `query`。计算属性读取了 `query.value`，所以当它变化时，模板再次读取 `results` 就能拿到新的书单。模板会自动解包这里的顶层 ref，因此只需要写 `results.length`。

### 清空时为什么能恢复

`filter` 返回新数组，原始书单一直都在。任何字符串都包含空字符串，所以关键词为空时，每本书都符合条件。

## 自己试一下

1. 搜索「海边」，再把输入框清空。
2. 输入几个空格，看看 `trim()` 起了什么作用。
3. 在列表上方加一行「共 {{ results.length }} 本」，观察数字怎样随输入变化。$md$),

('vue', 20, '给书单加一个收藏夹', $md$搜索时把一本书收藏起来，再把关键词删掉。列表的长度变了，书上的收藏标记应该跟着书走。

## 保存稳定的编号

在上一节的 `<script setup>` 中加入一个独立的集合，用书的 `id` 记录收藏状态。

```js
const favorites = ref(new Set())

function toggle(id) {
  const ids = favorites.value
  if (ids.has(id)) ids.delete(id)
  else ids.add(id)
}
```

## 让按钮说出当前状态

把原来的 `li` 换成下面这一段。用 `aria-pressed` 表达切换状态，屏幕阅读器也能识别按钮是否已按下。

```vue
<li v-for="book in results" :key="book.id">
  {{ book.title }}
  <button :aria-pressed="favorites.has(book.id)" @click="toggle(book.id)">
    {{ favorites.has(book.id) ? '已收藏' : '收藏' }}
  </button>
</li>
```

### 验证一个容易忽略的场景

搜「森林」时，《小森林》出现在第一个位置。收藏它，再清空搜索框。如果收藏标记跑到了第一本书上，就检查一下自己保存的是书的编号还是数组下标。

当前收藏只存在内存里，刷新页面会重置。$md$),

('vue', 30, '把列表项拆成组件', $md$书名、收藏按钮和状态样式已经占了好几行。把这一行抽成组件后，父组件只需要安排哪些书出现、收到点击后做什么。

## 子组件展示一本书

新建 `BookRow.vue`，用 props 接收数据，用事件把点击交回父组件。

```vue
<script setup>
defineProps({ title: String, saved: Boolean })
defineEmits(['toggle'])
</script>

<template>
  <li>
    {{ title }}
    <button :aria-pressed="saved" @click="$emit('toggle')">
      {{ saved ? '已收藏' : '收藏' }}
    </button>
  </li>
</template>
```

## 父组件负责更新

在 `App.vue` 的脚本中加入 `import BookRow from './BookRow.vue'`，再用下面的写法替换原来的列表项。

```vue
<BookRow
  v-for="book in results"
  :key="book.id"
  :title="book.title"
  :saved="favorites.has(book.id)"
  @toggle="toggle(book.id)"
/>
```

现在试着在收藏夹和搜索结果中各显示同一本书。只要两处都读取同一个 `favorites`，点任意一处，另一处的收藏标记也会跟着变。$md$),

('react', 10, '列表排序后，输入框跟着谁走', $md$有三个待办事项，每一行都有自己的输入框。在第二行写下草稿，然后在最前面插入一项。草稿如果出现在了别的任务旁边，可以先检查列表的 `key`。

## 让组件有稳定的身份

```tsx
{tasks.map(task => (
  <TaskRow key={task.id} task={task} />
))}
```

React 会在同一组兄弟节点中根据类型和 `key` 匹配前后两次渲染的元素。把数组下标当成标识，插入、排序或筛选时，原来的位置就可能换成另一条数据。

## 一个小实验

先让 `TaskRow` 使用自己的 `useState` 保存输入值。输入内容后交换第一项和第二项，分别试试 `key={index}` 和 `key={task.id}`。观察草稿跟随的是位置还是任务。

如果数据来自本地，创建任务时生成一次编号，之后一直保留它。每次渲染都生成新编号会让输入框反复重建。$md$),

('react', 20, '连续点三次，计数器加几', $md$一次点击想把阅读进度向前推进三页，可以先做个小实验。

## 在一次事件里排队更新

```tsx
const [page, setPage] = useState(1)

function forward() {
  setPage(n => n + 1)
  setPage(n => n + 1)
  setPage(n => n + 1)
}
```

这里的三个更新函数会依次收到上一步的结果。初始值是 1，点击一次后就到了第 4 页。

### 换一种写法

把每一行都换成 `setPage(page + 1)`。同一次点击里，三个表达式都从当前渲染读到了 1，于是三次传入的值都是 2。

## 放回真实界面

如果只需要「前进三页」这个动作，直接写 `setPage(n => Math.min(n + 3, totalPages))` 就够了。再试一下只剩一页的情况，确认页码能停在最后一页。$md$),

('go', 10, '写一个统计行数的小工具', $md$先从一条管道开始。左边的命令输出文本，右边的 Go 程序接收文本，最后只打印行数。

## 从标准输入读取

把这段代码保存到 `main.go`。

```go
package main

import (
    "bufio"
    "fmt"
    "log"
    "os"
)

func main() {
    scanner := bufio.NewScanner(os.Stdin)
    lines := 0
    for scanner.Scan() {
        lines++
    }
    if err := scanner.Err(); err != nil {
        log.Fatal(err)
    }
    fmt.Println(lines)
}
```

## 用三个输入检查结果

```sh
printf '春\n夏\n秋\n' | go run main.go
printf '春\n夏' | go run main.go
printf '' | go run main.go
```

输出依次为 3、2、0。第二个输入在「夏」后没有换行符，扫描器依然会返回最后一行。循环结束后检查 `scanner.Err()`，可以避免把读取中断时的部分结果当成最终统计。$md$),

('go', 20, '文件用完以后，谁来关', $md$打开一个文件时，顺手把释放资源的动作写在旁边，后面的代码就可以安心返回错误。

## 先确认打开成功

```go
func firstLine(path string) (string, error) {
    file, err := os.Open(path)
    if err != nil {
        return "", err
    }
    defer file.Close()

    scanner := bufio.NewScanner(file)
    if scanner.Scan() {
        return scanner.Text(), nil
    }
    return "", scanner.Err()
}
```

文件打开失败时会直接返回，此时没有需要关闭的文件。成功后，后面的两个返回分支都会在离开函数前执行 `Close`。

## 批量处理时留意作用域

`defer` 在所在函数返回时执行。如果循环中要依次读一千个文件，可以每次调用上面的 `firstLine`。这样处理下一份文件之前，上一份已经关闭了。$md$),

('postgres', 10, '统计每本手册的文档数量', $md$首页要展示每本公开手册的文章数。刚刚创建、还没有文章的手册也应该出现在列表里。

## 从手册表出发

```sql
SELECT b.title, count(d.id) AS document_count
FROM wiki.books AS b
LEFT JOIN wiki.documents AS d ON d.book_id = b.id
WHERE b.visible
GROUP BY b.id
ORDER BY b.position, b.id;
```

`LEFT JOIN` 会保留左表的每本手册。没有文档可匹配时，右表的列会填上 `NULL`。

### 为什么数的是 d.id

`count(*)` 会把没有匹配到文章的那行也算进去，结果变成 1。`count(d.id)` 只统计有文档编号的行，这样空手册才会得到 0。

## 加上筛选条件

只想统计最近七天更新过的文章时，可以把 `AND d.updated_at >= now() - interval '7 days'` 接在 `ON` 条件后。这样一周没更新的手册依然会出现。$md$),

('postgres', 20, '用查询计划读懂索引', $md$打开一本文档很多的手册，页面先取目录中的前二十个标题。把查询放进执行计划里，可以看清数据库为了这二十行做了多少工作。

## 观察读取顺序

```sql
EXPLAIN (ANALYZE, BUFFERS)
SELECT id, title
FROM wiki.documents
WHERE book_id = (SELECT id FROM wiki.books WHERE path = 'vue')
ORDER BY position, id
LIMIT 20;
```

这里运行的是只读查询。`ANALYZE` 会实际执行语句，所以先检查清楚要分析的 SQL。

## 从下往上读

- 先找出获取手册编号的步骤。
- 再看文档表使用了顺序扫描还是索引扫描。
- 最后检查有没有额外排序，以及真正返回了多少行。

索引 `(book_id, position, id)` 的第一列对应筛选条件，后两列对应目录顺序。样例表很小时，直接读完整张表可能更便宜，看到 `Seq Scan` 也很正常。$md$),

('docker', 10, '让运行镜像只带上程序', $md$编译 Go 服务需要工具链，启动已经编译好的服务通常只需要可执行文件。利用多阶段构建，两个阶段可以各取所需。

## 一个最小的 Dockerfile

假设当前目录是 Go 模块根目录，入口在 `cmd`，服务支持关闭 CGO。

```dockerfile
FROM golang:1.26 AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 go build -trimpath -o /app ./cmd

FROM scratch
COPY --from=build /app /app
USER 65532
ENTRYPOINT ["/app"]
```

## 构建前再检查两点

将 `.env`、本地数据目录和 `.git` 写进 `.dockerignore`，避免把它们发给构建器。程序如果要向外部服务发起 HTTPS 请求，还需要在最终镜像里放入可信根证书。

依赖文件单独复制，只有业务代码改变时，前面的下载步骤就有机会复用缓存。$md$),

('docker', 20, '从浏览器到容器，端口如何对应', $md$假设容器里的应用监听 `0.0.0.0:8080`，而你想在本机浏览器里通过 18080 端口访问。

## 读懂端口映射

```sh
docker run --name wiki-demo -d -p 127.0.0.1:18080:8080 my-app
```

从左往右依次是宿主机绑定地址、宿主机端口和容器端口。浏览器可以打开 `http://127.0.0.1:18080`。如果容器里的服务只绑定了自身的回环地址，端口映射通常无法把请求送到它。

## 先看进程，再看端口

```sh
docker ps -a --filter name=wiki-demo
docker logs --tail 30 wiki-demo
docker port wiki-demo
```

第一行查看进程是否仍在运行，第二行确认应用启动时打印的监听地址，第三行核对映射。查到哪一步不符合预期，就从那一步继续。$md$),

('coffee', 10, '一人份滤杯的起点', $md$第一杯先定下容易记住的分量。用 15 克咖啡粉，配 240 克水，粉水比正好是 1 比 16。

## 把秤留在滤杯下面

| 阶段 | 秤上的累计水量 | 观察 |
| --- | --- | --- |
| 润湿 | 45 克 | 有没有干粉露在表面 |
| 第一段 | 140 克 | 水流能否均匀经过粉层 |
| 第二段 | 240 克 | 记下水滴明显变慢的时间 |

把滤纸贴好，润湿后倒掉分享壶里的水。放入咖啡粉，轻轻摇平，电子秤归零，再开始注水。表中的数字是累计值，第二段只需要补进 100 克水。

## 留一口到稍凉时

第一口先闻香气。等杯子稍凉，再尝一次酸甜和余韵。把这两次感受和总时间记在同一行，下一杯才有可以对比的起点。$md$),

('coffee', 20, '下一杯只调整一个变量', $md$「不太好喝」很难指导下一次冲煮。试着把感受拆成入口、咽下和停留几秒后的变化。

## 一张可以复制的记录卡

- 豆子与烘焙日期：
- 粉量、水量、水温：
- 磨豆机与刻度：
- 注水节奏和总时间：
- 热的时候：
- 凉下来的时候：
- 下一杯只改：

## 把两杯放在一起

例如上一杯喝起来薄，入口的酸味很快消失。下一杯可以只把研磨调细一格，其余条件照旧。把两杯放到接近的温度，再各喝一小口。

最后写一句具体的比较，比如「第二杯凉下来还有一点蜂蜜的甜，但收尾比第一杯干」。这样即使过了一周，也能看出那一格研磨带来了什么变化。$md$),

('alps', 10, '给山路画一条声音地图', $md$一条步道可以用距离来记，也可以用声音来记。翻开笔记本，在纸上画出一条从左到右的线，起点和终点各留一点空白。

## 挑三个停留点

在适合停留的地方，选一处林缘、一片开阔地和一个能听见水声的位置。每处安静听半分钟，把最先听到的声音写在线上方，随后才分辨出来的写在线下方。

### 给声音加一点方向

- 左边持续的低声，像远处的溪流。
- 头顶偶尔响起的几下短音，可能是枝叶摩擦。
- 脚边一停下来就消失的沙沙声，来自鞋底。

## 回来看地图

给三个位置各选一个动词，读一遍这条线。只凭「响、散、停」这样的几个字，有时也能想起地形变化时的开合感。$md$),

('alps', 20, '用四格笔记收好一段山景', $md$山谷太宽，一张照片常常装不下眼前的层次。把纸折出四格，每一格只记一种尺度，反而容易下笔。

## 从远处慢慢收回来

| 位置 | 观察对象 | 记录方法 |
| --- | --- | --- |
| 左上 | 山脊线 | 一条连续的线 |
| 右上 | 云影 | 三块深浅不同的灰 |
| 左下 | 树林边缘 | 一组疏密变化的短线 |
| 右下 | 脚边的石头 | 一处纹理和一种颜色 |

### 给时间留个位置

在页脚写下日期、观察方向和大概的时刻。隔几分钟再抬头，看看云影落在了哪一段山坡上。用虚线补画第二次的位置，一张静止的纸上也能看出风经过的方向。$md$),

('kyoto', 10, '沿鸭川走过两座桥', $md$把三条大桥和四条大桥作为散步的两个端点。沿河向南走一段，过桥后再从另一侧折返。同一片水面，从两岸望过去会有两种构图。

## 去程看河面

从桥上先看一眼河道的方向，再沿岸挑一个能停下来的位置。拍第一张时只留水纹和岸边的草，第二张把桥面也放进画面，比较一下空间感。

## 回程看屋檐

换到另一岸，留意建筑、树冠和河堤之间的层次。选三处相似的屋檐，记下它们在水面上的倒影有什么不同。

### 路线也可以只走一半

如果只想坐一会儿，就把第二座桥当作终点。给笔记留一个问题，下次回到同一处时，光会从哪一侧照过来？$md$),

('kyoto', 20, '把街巷里的颜色做成一页手账', $md$京都街巷里有很多面积很小、却能让人记住一段路的颜色。先挑一个主题，例如布帘上的蓝，再用十分钟寻找它的变化。

## 找三种不同的蓝

- 暖帘上的蓝，注意织物透光的位置。
- 店铺招牌上的蓝，看看它和木色怎样搭配。
- 窗玻璃映出的蓝，换个角度再看一次。

## 回去以后排成一页

把三张照片裁成同样的比例，依次摆开。每张下面留一行，写下颜色来自什么材质、当时是晴天还是阴天。最后在页边画一个小小的路口，标出最喜欢的那一种蓝。

拍照前看看现场的提示，遇到禁拍标志就改用文字或速写记录。$md$)
) AS d(slug, pos, title, content)
JOIN wiki.books b ON b.path = d.slug
ORDER BY b.position, d.pos;

COMMIT;
