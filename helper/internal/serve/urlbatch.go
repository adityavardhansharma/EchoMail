package serve

import (
	"context"
	"fmt"
	"sync"
	"time"
)

// Cache misses that arrive together (a message's inline images, a prefetch burst) are resolved with one
// blobs:blobUrls call instead of one each. A request waits at most urlBatchWait for company; a batch holds at most
// urlBatchMax ids.
const (
	urlBatchWait = 3 * time.Millisecond
	urlBatchMax  = 50
)

type urlResult struct {
	u   blobURL
	err error
}

type urlWaiter struct {
	id  string
	out chan urlResult
}

type urlBatch struct {
	sess, kind string
	waiters    []urlWaiter
}

type urlBatcher struct {
	mu      sync.Mutex
	pending map[string]*urlBatch // by kind + session
	resolve func(ctx context.Context, sess, kind string, ids []string) (map[string]blobURL, error)
	ctx     context.Context
}

func newURLBatcher(ctx context.Context, resolve func(context.Context, string, string, []string) (map[string]blobURL, error)) *urlBatcher {
	return &urlBatcher{pending: map[string]*urlBatch{}, resolve: resolve, ctx: ctx}
}

func (b *urlBatcher) get(ctx context.Context, sess, kind, id string) (blobURL, error) {
	w := urlWaiter{id: id, out: make(chan urlResult, 1)}
	key := kind + "\x00" + sess
	b.mu.Lock()
	batch := b.pending[key]
	if batch == nil {
		batch = &urlBatch{sess: sess, kind: kind}
		b.pending[key] = batch
		time.AfterFunc(urlBatchWait, func() { b.flush(key, batch) })
	}
	batch.waiters = append(batch.waiters, w)
	if len(batch.waiters) >= urlBatchMax {
		delete(b.pending, key)
		go b.run(batch)
	}
	b.mu.Unlock()
	select {
	case r := <-w.out:
		return r.u, r.err
	case <-ctx.Done():
		return blobURL{}, ctx.Err()
	}
}

func (b *urlBatcher) flush(key string, batch *urlBatch) {
	b.mu.Lock()
	if b.pending[key] != batch {
		b.mu.Unlock()
		return // already sent when it filled up
	}
	delete(b.pending, key)
	b.mu.Unlock()
	b.run(batch)
}

func (b *urlBatcher) run(batch *urlBatch) {
	seen := map[string]bool{}
	ids := make([]string, 0, len(batch.waiters))
	for _, w := range batch.waiters {
		if !seen[w.id] {
			seen[w.id] = true
			ids = append(ids, w.id)
		}
	}
	urls, err := b.resolve(b.ctx, batch.sess, batch.kind, ids)
	for _, w := range batch.waiters {
		u, ok := urls[w.id]
		switch {
		case err != nil:
			w.out <- urlResult{err: err}
		case !ok || u.URL == "":
			w.out <- urlResult{err: fmt.Errorf("%w: no such blob", ErrNotFound)}
		default:
			w.out <- urlResult{u: u}
		}
	}
}
