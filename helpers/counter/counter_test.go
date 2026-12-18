package counter

import (
	"errors"
	"testing"
	"time"
)

func TestCounter(t *testing.T) {
	c := New()
	if c == nil {
		t.Fatal("NewCounter returned nil")
	}

	t.Run("Initial Value", func(t *testing.T) {
		if got := c.Value(); got != 0 {
			t.Fatalf("initial value: want 0, got %d", got)
		}
	})

	t.Run("WaitAbove", func(t *testing.T) {
		done := make(chan struct{})
		t.Cleanup(func() {
			select {
			case <-done:
			case <-time.After(2 * time.Second):
				t.Error("counter worker did not finish")
			}
		})
		// Start a goroutine to increment the counter
		go func() {
			defer close(done)
			for i := 0; i < 10; i++ {
				c.Increment()
				time.Sleep(10 * time.Millisecond)
			}
		}()

		// Wait for the counter to go above 5
		if err := <-c.WaitAbove(5, 2*time.Second); err != nil {
			t.Fatal("WaitAbove returned error:", err)
		}
	})

	t.Run("WaitBelow", func(t *testing.T) {
		done := make(chan struct{})
		t.Cleanup(func() {
			select {
			case <-done:
			case <-time.After(2 * time.Second):
				t.Error("counter worker did not finish")
			}
		})
		// Start a goroutine to decrement the counter
		go func() {
			defer close(done)
			for i := 0; i < 10; i++ {
				c.Decrement()
				time.Sleep(10 * time.Millisecond)
			}
		}()

		// Wait for the counter to go below 5
		if err := <-c.WaitBelow(5, 2*time.Second); err != nil {
			t.Fatal("WaitBelow returned error:", err)
		}
	})

	t.Run("Set", func(t *testing.T) {
		c.Set(42)
		if got := c.Value(); got != 42 {
			t.Fatalf("after set: want 42, got %d", got)
		}
	})

	t.Run("Reset", func(t *testing.T) {
		c.Reset()
		if got := c.Value(); got != 0 {
			t.Fatalf("after reset: want 0, got %d", got)
		}
	})

	t.Run("Add", func(t *testing.T) {
		c.Add(10)
		if got := c.Value(); got != 10 {
			t.Fatalf("after add: want 10, got %d", got)
		}
	})

	t.Run("Subtract", func(t *testing.T) {
		c.Subtract(5)
		if got := c.Value(); got != 5 {
			t.Fatalf("after subtract: want 5, got %d", got)
		}
	})
}

func TestWaitAboveTimeout(t *testing.T) {
	c := New()
	if c == nil {
		t.Fatal("NewCounter returned nil")
	}

	err := <-c.WaitAbove(1, 1*time.Second)
	if err == nil || !errors.Is(err, ErrTimeout) {
		t.Fatal("WaitAbove should have timed out but didn't")
	}
}

func TestWaitBelowTimeout(t *testing.T) {
	c := New()
	if c == nil {
		t.Fatal("NewCounter returned nil")
	}

	c.Set(10)

	err := <-c.WaitBelow(5, 1*time.Second)
	if err == nil || !errors.Is(err, ErrTimeout) {
		t.Fatal("WaitBelow should have timed out but didn't")
	}
}

// An already-satisfied condition must win even when the timeout is shorter than a poll.
func TestWaitSatisfiedBeforeFirstPoll(t *testing.T) {
	for _, timeout := range []time.Duration{0, time.Millisecond} {
		for _, tc := range []struct {
			name  string
			value int64
			wait  func(*Counter, int64, time.Duration) <-chan error
		}{
			{"above-equal", 5, (*Counter).WaitAbove},
			{"above-beyond", 6, (*Counter).WaitAbove},
			{"below-equal", 5, (*Counter).WaitBelow},
			{"below-beyond", 4, (*Counter).WaitBelow},
		} {
			t.Run(tc.name+"/"+timeout.String(), func(t *testing.T) {
				c := New()
				c.Set(tc.value)
				if err := <-tc.wait(c, 5, timeout); err != nil {
					t.Fatalf("already-satisfied wait: %v", err)
				}
			})
		}
	}
}

func TestWaitUnsatisfiedWithZeroTimeout(t *testing.T) {
	for _, tc := range []struct {
		name  string
		value int64
		wait  func(*Counter, int64, time.Duration) <-chan error
	}{
		{"above", 4, (*Counter).WaitAbove},
		{"below", 6, (*Counter).WaitBelow},
	} {
		t.Run(tc.name, func(t *testing.T) {
			c := New()
			c.Set(tc.value)
			if err := <-tc.wait(c, 5, 0); !errors.Is(err, ErrTimeout) {
				t.Fatalf("unmet wait error = %v, want ErrTimeout", err)
			}
		})
	}
}
