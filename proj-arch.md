# Go 后端开发指南

**按业务分包，包内轻量分层。** 改订单功能，先找 `internal/order/`。请求解析、业务流程和数据访问各有分工，默认放在同一个 Go 包中。简单功能可以少写几层，复杂规则可以提取成领域对象的方法。

[AI 工作约定](#ai-工作约定) · [新项目起步](#新项目起步) · [代码放在哪里](#代码放在哪里) · [跨模块协作](#跨模块协作) · [何时引入领域建模](#何时引入领域建模) · [提交前检查](#提交前检查) · [可运行示例](#可运行示例)

> Go [官方服务端布局指南](https://go.dev/doc/modules/layout#server-project)建议用 `cmd/` 集中放程序入口，用 `internal/` 存放服务内部实现。下文的业务分包方式、文件名和分层规则是本项目的工程约定。Go 官方没有指定三层架构或领域驱动设计（DDD）。

## AI 工作约定

1. **先读再改。** 查看 `go.mod`、仓库开发说明、同模块相近用例、调用方和测试。先确认现有行为，沿用项目里的路由、错误格式、存储和测试方式。
2. **先找业务归属。** 优先扩展已有业务包。新需求涉及几个模块时，明确谁拥有数据、谁负责业务决策、谁协调流程。
3. **控制改动范围。** 只创建当前用例需要的文件。不要照抄示例中的业务名、依赖或状态码，不要顺手重构无关模块。新增依赖、改表或变更对外接口时，说明原因和兼容性影响。
4. **用测试说明行为。** 修复缺陷时，先用失败的测试复现问题。新增功能时，覆盖成功和关键失败路径。需求没说明的业务规则，先查已有契约和测试，仍有歧义且影响结果时再询问。
5. **交付时说明改动和验证结果。** 列出实际运行的检查，说明跳过或失败的原因，以及仍需关注的风险。

### 给 AI 的任务模板

**从空仓库开始**

> 请按根目录 README.md 的约定初始化「服务名」，Go 模块路径为「模块路径」。第一个用例是「业务行为和验收条件」。只建这个用例需要的包和文件，写好测试，补充本地启动命令与验证请求。

**修改已有功能**

> 请先阅读根目录 README.md 和相关模块的现有代码，再实现「需求」。预期行为是「成功条件、失败条件、重复请求的处理方式」。保持「需要兼容的接口或数据」不变。补充测试并运行相关检查，最后说明改了什么、为什么这样改、如何验证。

## 新项目起步

一个服务起步时可以只建一个 Go 模块（module），用根目录的 `go.mod` 管理依赖。订单、课程等业务模块各自建一个 Go 包（package），共用这份 `go.mod`。

1. 在空仓库执行 `go mod init example.com/shop`，将示例路径替换为实际仓库的模块路径。已有 `go.mod` 时沿用原路径。
2. 创建 `cmd/server/main.go` 和第一个业务包。先实现一个能测试的用例，再按需添加第二个模块、数据库或后台任务。
3. 在本文件顶部补充服务用途、Go 版本、必要配置、启动命令和一个可验证的请求。敏感配置只记录变量名和获取方式。

以订单和课程两个模块为例，先按业务找目录，再按职责找文件。空项目无需一次性创建所有文件。

```text
.
├── go.mod
├── cmd/
│   └── server/
│       └── main.go
└── internal/
    ├── order/
    │   ├── handler.go
    │   ├── service.go
    │   ├── order.go
    │   ├── repository.go
    │   └── service_test.go
    ├── course/
    │   ├── handler.go
    │   └── query.go
    └── platform/
        └── database/
            └── postgres.go
```

`internal/order/` 下的实现文件都声明 `package order`。同包文件可以直接调用彼此未导出的函数。**文件名方便定位职责，编译器不会检查调用是否越层。** 代码评审时要看实际调用关系。

## 代码放在哪里

以 `POST /orders/{id}/cancel` 为例。一次请求进入 Handler，Service 读取订单，调用 `Order.Cancel()` 判断并修改状态，再通过 Repository 保存。最后由 Handler 把结果转换成 HTTP 响应。

| 要解决的问题 | 放在哪里 | 取消订单的例子 |
| --- | --- | --- |
| 程序如何启动、依赖如何组装 | `cmd/server/main.go` | 创建存储和 Service，注册路由 |
| 请求格式是否合法、返回什么响应 | `handler.go` | 解析订单 ID，把找不到订单的错误映射为 404 |
| 一个用例按什么顺序执行 | `service.go` | 读订单、调用取消规则、保存结果，必要时划定事务范围 |
| 哪些状态允许取消 | `order.go` 或 `model.go` | `Order.Cancel()` 只允许待支付订单变为已取消 |
| 如何读写数据、处理并发更新 | `repository.go` | 仅当原状态仍匹配时更新，检查实际更新结果 |
| 多个模块如何共用连接 | `platform/database/` | 初始化连接池，订单 SQL 留在订单包 |
| 如何证明行为正确 | 相邻的 `*_test.go` | 取消已支付订单应失败，且原状态不变 |

**简单查询可以更短。** 课程列表只有分页和筛选时，Handler 可以调用 `query.go` 中的查询方法。SQL 留在查询方法里。出现权限判断、多个数据源或事务后，再由 Service 协调。

### 包内约定

- 用业务名或具体用途命名包，如 `order`、`course`。先把代码放在使用它的模块里，避免将无关功能集中到 `common`、`utils` 等包。参见 [Go 包命名建议](https://go.dev/blog/package-names#bad-package-names)。
- 将请求的 `r.Context()` 传给 Service，再传到数据库或远程调用。需要访问外部资源的方法把 `context.Context` 放在第一个参数。纯业务方法如 `Order.Cancel()` 无需接收请求对象。
- 构造函数传入所需依赖，优先使用具体类型。需要替换实现或限制调用方可用的方法时，由使用方定义小接口。详见 [Go 接口建议](https://go.dev/wiki/CodeReviewComments#interfaces)。
- 业务层返回业务错误。需要补充上下文时用 `fmt.Errorf("load order %d: %w", id, err)` 包装，调用方用 `errors.Is` 或 `errors.As` 判断。对外响应隐藏底层错误细节。
- 涉及多次数据库写入且要求共同成功时，由 Service 确定事务范围，确保相关操作都使用同一事务。单次条件更新也要检查影响行数，避免把并发冲突当作成功。
- 请求、业务对象和表结构的字段或约束不同时，分开定义类型。对外返回数据时显式选择允许公开的字段。

## 跨模块协作

假设下单前需要判断学生是否有购课资格。资格规则由 `student` 模块维护，`order` 模块只需要判断结果。

1. 在 `order` 包的使用处定义小接口，如 `StudentEligibility`，只声明 `Eligible(ctx context.Context, studentID int64) (bool, error)`。
2. 由 `student.Service` 提供同签名的方法，在 `main.go` 中把它传给订单服务。订单模块无需直接查询学生表，学生模块也无需导入订单包。
3. 如果两个模块开始互相依赖，先检查规则归属。若「选课并下单」有独立的流程和失败处理，可由 `internal/enrollment/` 协调两个模块。

按 Go 的 [internal 导入限制](https://pkg.go.dev/cmd/go#hdr-Internal_Directories)，只有位于 `internal` 的父目录及其子目录中的代码才能导入其中的包。根目录下的 `internal/` 仍允许兄弟包之间单向导入。Go 禁止循环导入，遇到循环时先检查业务边界。

## 何时引入领域建模

先看业务规则在哪里重复、哪些数据必须一起保持一致，再决定是否拆包。

| 代码中出现的信号 | 优先采取的做法 |
| --- | --- |
| 查询只做筛选、排序和分页 | 保留查询方法，省去只转发参数的 Service |
| 用户操作和定时任务都要判断订单能否取消 | 将判断收进 `Order.Cancel()`，分别测试允许和拒绝的状态 |
| 支付、退款、权益各自有独立规则，使用同一字段却含义不同 | 明确各模块的业务术语和数据归属，再设计模块间的调用契约 |
| 包内反复出现绕过规则的写操作 | 收紧导出的类型和方法。需要编译器隔离时，再拆出有明确职责的包 |

DDD 可以从统一业务术语、明确边界和集中关键规则开始。只有在具体问题出现后，才为相应模块增加抽象。其他模块可以继续保持简单。

## 提交前检查

- [ ] 业务规则只有一个维护位置。HTTP、定时任务和消息消费者复用同一条规则。
- [ ] 失败时数据保持预期状态。涉及并发或重试时，已验证冲突和重复请求的行为。
- [ ] 对外接口或数据结构有变化时，已检查调用方并更新相关说明。
- [ ] 对本次修改的 Go 文件运行 `gofmt -w`，并在模块根目录执行以下检查。

```sh
go test ./...
go vet ./...
```

涉及共享内存或并发改动时，在环境支持的情况下加跑 `go test -race ./...`。修改 SQL 或事务时，使用测试数据库验证条件更新、约束和回滚行为。

## 可运行示例

用「取消订单」走一遍完整请求。示例约定只有待支付订单可以取消。重复取消和取消已支付订单都返回 `409`。实际项目按自身接口契约处理。

示例只依赖标准库，使用 [Go 1.22 新增的路由语法](https://go.dev/blog/routing-enhancements)。请在独立的空目录中练习，使用 Go 1.22 或更高版本。服务只监听本机，订单存在内存中，重启后复原。示例省略了用户鉴权和持久化。

<details>
<summary>展开查看 6 个文件、测试命令和请求示例</summary>

```sh
go mod init example.com/shop
mkdir -p cmd/server internal/order
```

将以下代码分别保存到对应路径。练习中使用 `example.com/shop`，这样入口文件的导入路径可直接使用。

### `internal/order/order.go`

领域对象只处理状态变化，测试这条规则无需启动 HTTP 服务。

```go
package order

import "errors"

type Status string

const (
	Pending   Status = "pending"
	Paid      Status = "paid"
	Cancelled Status = "cancelled"
)

var ErrCannotCancel = errors.New("order cannot be cancelled")

type Order struct {
	ID     int64
	Status Status
}

func (o *Order) Cancel() error {
	if o.Status != Pending {
		return ErrCannotCancel
	}
	o.Status = Cancelled
	return nil
}
```

### `internal/order/service.go`

Service 只依赖读取订单和更新状态这两个操作。保存时带上读取到的原状态。

```go
package order

import (
	"context"
	"errors"
)

var (
	ErrNotFound = errors.New("order not found")
	ErrConflict = errors.New("order status changed")
)

type Store interface {
	Get(ctx context.Context, id int64) (Order, error)
	UpdateStatus(ctx context.Context, id int64, from, to Status) error
}

type Service struct {
	store Store
}

func NewService(store Store) *Service {
	return &Service{store: store}
}

func (s *Service) Cancel(ctx context.Context, id int64) error {
	o, err := s.store.Get(ctx, id)
	if err != nil {
		return err
	}
	before := o.Status
	if err := o.Cancel(); err != nil {
		return err
	}
	return s.store.UpdateStatus(ctx, id, before, o.Status)
}
```

### `internal/order/repository.go`

内存实现把「检查原状态」和「写入新状态」放在同一把锁内。这样即使读取后有人完成支付，取消操作也无法覆盖支付结果。

```go
package order

import (
	"context"
	"sync"
)

type MemoryStore struct {
	mu     sync.Mutex
	orders map[int64]Order
}

func NewMemoryStore(seed ...Order) *MemoryStore {
	s := &MemoryStore{orders: make(map[int64]Order)}
	for _, o := range seed {
		s.orders[o.ID] = o
	}
	return s
}

func (s *MemoryStore) Get(ctx context.Context, id int64) (Order, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return Order{}, err
	}
	o, ok := s.orders[id]
	if !ok {
		return Order{}, ErrNotFound
	}
	return o, nil
}

func (s *MemoryStore) UpdateStatus(ctx context.Context, id int64, from, to Status) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return err
	}
	o, ok := s.orders[id]
	if !ok {
		return ErrNotFound
	}
	if o.Status != from {
		return ErrConflict
	}
	o.Status = to
	s.orders[id] = o
	return nil
}
```

### `internal/order/handler.go`

Handler 解析路径参数，调用 Service，再把业务错误映射为 HTTP 状态码。

```go
package order

import (
	"errors"
	"net/http"
	"strconv"
)

func RegisterRoutes(mux *http.ServeMux, svc *Service) {
	mux.HandleFunc("POST /orders/{id}/cancel", func(w http.ResponseWriter, r *http.Request) {
		id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
		if err != nil || id <= 0 {
			http.Error(w, "invalid order id", http.StatusBadRequest)
			return
		}

		err = svc.Cancel(r.Context(), id)
		switch {
		case err == nil:
			w.WriteHeader(http.StatusNoContent)
		case errors.Is(err, ErrNotFound):
			http.Error(w, "order not found", http.StatusNotFound)
		case errors.Is(err, ErrCannotCancel), errors.Is(err, ErrConflict):
			http.Error(w, "order cannot be cancelled", http.StatusConflict)
		default:
			http.Error(w, "internal error", http.StatusInternalServerError)
		}
	})
}
```

### `cmd/server/main.go`

入口组装依赖，并准备一笔待支付订单和一笔已支付订单。

```go
package main

import (
	"log"
	"net/http"

	"example.com/shop/internal/order"
)

func main() {
	store := order.NewMemoryStore(
		order.Order{ID: 1, Status: order.Pending},
		order.Order{ID: 2, Status: order.Paid},
	)
	mux := http.NewServeMux()
	order.RegisterRoutes(mux, order.NewService(store))
	log.Fatal(http.ListenAndServe("127.0.0.1:8080", mux))
}
```

### `internal/order/service_test.go`

测试直接调用 Service，同时检查返回的错误和存储中的最终状态。

```go
package order

import (
	"context"
	"errors"
	"testing"
)

func TestCancel(t *testing.T) {
	ctx := context.Background()
	store := NewMemoryStore(Order{ID: 1, Status: Pending}, Order{ID: 2, Status: Paid})
	svc := NewService(store)

	if err := svc.Cancel(ctx, 1); err != nil {
		t.Fatal(err)
	}
	if err := svc.Cancel(ctx, 1); !errors.Is(err, ErrCannotCancel) {
		t.Fatalf("repeat cancel: %v", err)
	}
	if err := svc.Cancel(ctx, 2); !errors.Is(err, ErrCannotCancel) {
		t.Fatalf("cancel paid order: %v", err)
	}
	if err := svc.Cancel(ctx, 3); !errors.Is(err, ErrNotFound) {
		t.Fatalf("missing order: %v", err)
	}

	for id, want := range map[int64]Status{1: Cancelled, 2: Paid} {
		got, err := store.Get(ctx, id)
		if err != nil || got.Status != want {
			t.Errorf("order %d: got %q, want %q, err=%v", id, got.Status, want, err)
		}
	}
}
```

### 运行和验证

在示例根目录执行以下命令。

```sh
go test ./...
go vet ./...
go run ./cmd/server
```

服务启动后，打开另一个终端，按顺序执行以下请求。

```sh
curl -i -X POST http://127.0.0.1:8080/orders/1/cancel
curl -i -X POST http://127.0.0.1:8080/orders/1/cancel
curl -i -X POST http://127.0.0.1:8080/orders/2/cancel
curl -i -X POST http://127.0.0.1:8080/orders/3/cancel
curl -i -X POST http://127.0.0.1:8080/orders/abc/cancel
```

预期依次收到 `204`（取消成功）、`409`（重复取消）、`409`（已支付）、`404`（不存在）、`400`（ID 格式错误）。在服务终端按 `Ctrl+C` 停止。

**练习。** 把「已取消的订单再次取消」改为返回 `204`，已支付订单仍返回 `409`。先修改测试，再处理重复取消。检查 HTTP 之外的调用方能否复用该行为，以及第二次请求是否触发了多余的写入。

</details>
