package library

import (
	"slices"

	"github.com/danielgtaylor/huma/v2"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// 仅排序时将分组视作虚拟父级。正数代表文档，负数代表分组，0 代表手册根。
// 在数据库和接口中两类 ID 始终分开，子文档的 parent_id 只指向文档。
type directoryOrder struct {
	parent   map[int64]int64
	children map[int64][]int64
}

func loadOrder(tx *gorm.DB, bookID int64) (directoryOrder, error) {
	order := directoryOrder{make(map[int64]int64), make(map[int64][]int64)}
	var rows []struct{ Key, Parent int64 }
	err := tx.Raw(`SELECT id AS key, coalesce(parent_id, -section_id, 0) AS parent, position
		FROM documents WHERE book_id = ?
		UNION ALL SELECT -id, 0, position FROM book_sections WHERE book_id = ?
		ORDER BY position, key`, bookID, bookID).Scan(&rows).Error
	for _, row := range rows {
		order.parent[row.Key] = row.Parent
		order.children[row.Parent] = append(order.children[row.Parent], row.Key)
	}
	return order, err
}

func lastRootPosition(tx *gorm.DB, bookID int64) (int64, error) {
	var last int64
	err := tx.Raw(`SELECT greatest(0,
		(SELECT max(position) FROM documents WHERE book_id = ? AND parent_id IS NULL),
		(SELECT max(position) FROM book_sections WHERE book_id = ?))`, bookID, bookID).Scan(&last).Error
	return last, err
}

// 普通追加不必读取整本目录。向分组追加时，先给批内的顶层条目留出连续位置。
func reservePositions(tx *gorm.DB, batch ImportDocuments, ids []int64) (int64, error) {
	if batch.ParentID != nil {
		var last int64
		err := tx.Raw("SELECT coalesce(max(position), 0) FROM documents WHERE book_id = ? AND parent_id = ?", batch.BookID, batch.ParentID).Scan(&last).Error
		return last + 1, err
	}
	if batch.SectionID == nil {
		last, err := lastRootPosition(tx, batch.BookID)
		return last + 1, err
	}
	order, err := loadOrder(tx, batch.BookID)
	if err != nil {
		return 0, err
	}
	section := -*batch.SectionID
	if _, ok := order.parent[section]; !ok {
		return 0, gorm.ErrRecordNotFound
	}
	var roots []int64
	for i, entry := range batch.Documents {
		if entry.ParentIndex == nil {
			roots = append(roots, ids[i])
		}
	}
	return order.insert(tx, section, len(order.children[section]), roots)
}

// 分组和顶层文档共用一套序号，整组移动时组内文档跟随。子文档保留各自的同级顺序。
func (o directoryOrder) siblings(parent int64) []int64 {
	if parent > 0 {
		return o.children[parent]
	}
	var roots []int64
	for _, id := range o.children[0] {
		roots = append(roots, id)
		if id < 0 {
			roots = append(roots, o.children[id]...)
		}
	}
	return roots
}

// 导入和复制时先给尚未写入的 ID 留位，返回首篇文档的序号。
func (o directoryOrder) insert(tx *gorm.DB, parent int64, at int, ids []int64) (int64, error) {
	o.children[parent] = slices.Insert(o.children[parent], at, ids...)
	ordered := o.siblings(parent)
	return int64(slices.Index(ordered, ids[0]) + 1), writePositions(tx, ordered)
}

func writePositions(tx *gorm.DB, ids []int64) error {
	if len(ids) == 0 {
		return nil
	}
	list := clause.Expr{SQL: "?", Vars: []any{ids}, WithoutParentheses: true}
	if err := tx.Exec(`UPDATE documents AS d SET position = s.pos
		FROM unnest(ARRAY[?]::bigint[]) WITH ORDINALITY AS s(id, pos)
		WHERE s.id > 0 AND d.id = s.id AND d.position <> s.pos`, list).Error; err != nil {
		return err
	}
	if slices.ContainsFunc(ids, func(id int64) bool { return id < 0 }) {
		return tx.Exec(`UPDATE book_sections AS b SET position = s.pos
			FROM unnest(ARRAY[?]::bigint[]) WITH ORDINALITY AS s(id, pos)
			WHERE s.id < 0 AND b.id = -s.id AND b.position <> s.pos`, list).Error
	}
	return nil
}

func moveEntry(db *gorm.DB, kind string, id int64, move MoveDocument) (DocumentList, error) {
	var list DocumentList
	err := db.Transaction(func(tx *gorm.DB) error {
		bookID, err := lockBook(tx, kind, id)
		if err != nil {
			return err
		}
		order, err := loadOrder(tx, bookID)
		if err != nil {
			return err
		}
		source, target := id, move.TargetID
		if kind == "section" {
			source = -source
		}
		if move.TargetType == "section" {
			target = -target
		}
		from, hasSource := order.parent[source]
		to, hasTarget := order.parent[target]
		if !hasSource || !hasTarget {
			return gorm.ErrRecordNotFound
		}
		if source < 0 && (move.Placement == "inside" || to != 0 || source == target) {
			return huma.Error409Conflict("分组只能在手册顶层排序")
		}
		for p, depth := target, 0; p != 0; p, depth = order.parent[p], depth+1 {
			if p == source || depth >= len(order.parent) {
				return huma.Error409Conflict("不能将文档移到自身或子文档中")
			}
		}
		index := slices.Index(order.children[from], source)
		order.children[from] = slices.Delete(order.children[from], index, index+1)
		if move.Placement == "inside" {
			to = target
			index = len(order.children[to])
		} else {
			index = slices.Index(order.children[to], target)
			if move.Placement == "after" {
				index++
			}
		}
		if from != to {
			if err := tx.Exec(`UPDATE documents SET parent_id = nullif(?::bigint, 0), section_id = nullif(?::bigint, 0) WHERE id = ?`,
				max(to, 0), max(-to, 0), source).Error; err != nil {
				return err
			}
			// 从一个顶层位置移动到另一个顶层位置只需重排一次。
			if from > 0 || to > 0 {
				if err := writePositions(tx, order.siblings(from)); err != nil {
					return err
				}
			}
		}
		if _, err := order.insert(tx, to, index, []int64{source}); err != nil {
			return err
		}
		return listDirectory(tx, bookID, true, false, &list)
	})
	return list, err
}
