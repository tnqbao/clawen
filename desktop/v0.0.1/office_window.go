package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"os"
	"os/exec"
	"sync"
	"time"

	wailsruntime "github.com/wailsapp/wails/v2/pkg/runtime"
)

const (
	officeEventTopic      = "clawen:office-window-event"
	officeStateTopic      = "clawen:office-window-state"
	officeChildArg        = "--office-window"
	officeStartTimeout    = 30 * time.Second
	officeCloseTimeout    = 1500 * time.Millisecond
	officeMaxMessageBytes = 1024 * 1024
)

type officeAgent struct {
	ID            string `json:"id"`
	Name          string `json:"name"`
	Avatar        string `json:"avatar"`
	OpenChats     int    `json:"openChats"`
	Status        string `json:"status"`
	ScreenKey     string `json:"screenKey,omitempty"`
	ActivityLabel string `json:"activityLabel,omitempty"`
}

type officeSummon struct {
	ID    string `json:"id"`
	Token int64  `json:"token"`
}

// Only presentation IDs, statuses and order cross the detached Office pipe.
type officeTeamTask struct {
	ID        string `json:"id"`
	RunID     string `json:"runId"`
	LeadID    string `json:"leadId"`
	WorkerID  string `json:"workerId"`
	Status    string `json:"status"`
	AttemptID string `json:"attemptId"`
}

type officeTeamEvent struct {
	Sequence  int64  `json:"sequence"`
	RunID     string `json:"runId"`
	TaskID    string `json:"taskId"`
	AttemptID string `json:"attemptId"`
	Kind      string `json:"kind"`
	Status    string `json:"status"`
}

type officeTeamState struct {
	Sequence int64             `json:"sequence"`
	Tasks    []officeTeamTask  `json:"tasks"`
	Events   []officeTeamEvent `json:"events"`
}

type officeState struct {
	Agents   []officeAgent    `json:"agents"`
	Selected string           `json:"selected"`
	Summon   *officeSummon    `json:"summon"`
	Theme    string           `json:"theme"`
	Locale   string           `json:"locale"`
	Team     *officeTeamState `json:"team,omitempty"`
}

type officeEvent struct {
	Type  string `json:"type"`
	ID    string `json:"id,omitempty"`
	Token int64  `json:"token,omitempty"`
}

type officeProcess struct {
	command   *exec.Cmd
	input     io.WriteCloser
	latest    chan officeState
	finished  chan struct{}
	ready     chan struct{}
	closeOnce sync.Once
	readyOnce sync.Once
}

func (p *officeProcess) close() {
	p.closeOnce.Do(func() {
		_ = p.input.Close()

		go func() {
			timer := time.NewTimer(officeCloseTimeout)
			defer timer.Stop()

			select {
			case <-p.finished:
			case <-timer.C:
				_ = p.command.Process.Kill()
			}
		}()
	})
}

// OfficeWindow owns one presentation-only child. The OS pipes carry only a
// bounded visual state and interaction events, never prompts or workspace data.
type OfficeWindow struct {
	mu    sync.Mutex
	ctx   context.Context
	child *officeProcess
}

func (o *OfficeWindow) startup(ctx context.Context) {
	o.mu.Lock()
	defer o.mu.Unlock()

	o.ctx = ctx
}

func (o *OfficeWindow) shutdown() {
	o.mu.Lock()
	child := o.child
	o.ctx = nil
	o.mu.Unlock()

	if child == nil {
		return
	}

	child.close()
	select {
	case <-child.finished:
	case <-time.After(2 * officeCloseTimeout):
	}
}

func (o *OfficeWindow) Open(state officeState) error {
	o.mu.Lock()
	defer o.mu.Unlock()

	if o.ctx == nil {
		return errors.New("office window unavailable")
	}

	if o.child != nil {
		return errors.New("office window is already open")
	}

	exe, err := os.Executable()
	if err != nil {
		return errors.New("cannot locate Clawen executable")
	}

	command := exec.Command(exe, officeChildArg)
	command.Stderr = os.Stderr
	input, err := command.StdinPipe()
	if err != nil {
		return errors.New("cannot create office window input")
	}

	output, err := command.StdoutPipe()
	if err != nil {
		input.Close()
		return errors.New("cannot create office window output")
	}

	if err := command.Start(); err != nil {
		input.Close()
		output.Close()
		return errors.New("cannot start office window")
	}

	child := &officeProcess{
		command: command, input: input, latest: make(chan officeState, 1),
		finished: make(chan struct{}), ready: make(chan struct{}),
	}
	o.child = child
	child.latest <- state

	go child.write()
	go o.readChild(child, output)
	go child.waitForReady()

	return nil
}

func (o *OfficeWindow) Update(state officeState) {
	o.mu.Lock()
	defer o.mu.Unlock()

	if o.child == nil {
		return
	}

	// The latest snapshot always includes the current summon. Coalescing stale
	// snapshots cannot strand a queued chat request or accumulate pipe writes.
	select {
	case <-o.child.latest:
	default:
	}
	o.child.latest <- state
}

func (o *OfficeWindow) Dock() {
	o.mu.Lock()
	defer o.mu.Unlock()

	if o.child != nil {
		o.child.close()
	}
}

func (o *OfficeWindow) Active() bool {
	o.mu.Lock()
	defer o.mu.Unlock()

	return o.child != nil
}

func (p *officeProcess) write() {
	encoder := json.NewEncoder(p.input)

	for {
		select {
		case <-p.finished:
			return
		case state := <-p.latest:
			if err := encoder.Encode(state); err != nil {
				p.close()
				return
			}
		}
	}
}

func (p *officeProcess) waitForReady() {
	timer := time.NewTimer(officeStartTimeout)
	defer timer.Stop()

	select {
	case <-p.ready:
	case <-p.finished:
	case <-timer.C:
		p.close()
	}
}

func (o *OfficeWindow) readChild(p *officeProcess, output io.ReadCloser) {
	scanOfficeMessages[officeEvent](output, func(event officeEvent) {
		switch event.Type {
		case "ready":
			p.readyOnce.Do(func() { close(p.ready) })
		case "select", "arrived":
			if event.ID == "" {
				return
			}
		default:
			return
		}

		o.mu.Lock()
		defer o.mu.Unlock()

		if o.child == p && o.ctx != nil {
			wailsruntime.EventsEmit(o.ctx, officeEventTopic, event)
		}
	})

	p.close()
	if err := p.command.Wait(); err != nil {
		log.Print("Clawen detached office process exited unexpectedly")
	}
	close(p.finished)

	o.mu.Lock()
	defer o.mu.Unlock()

	if o.child != p {
		return
	}

	o.child = nil
	if o.ctx != nil {
		wailsruntime.EventsEmit(o.ctx, officeEventTopic, officeEvent{Type: "closed"})
	}
}

func scanOfficeMessages[T any](reader io.Reader, handle func(T)) {
	scanner := bufio.NewScanner(reader)
	scanner.Buffer(make([]byte, 4096), officeMaxMessageBytes)
	for scanner.Scan() {
		var event T
		if err := json.Unmarshal(scanner.Bytes(), &event); err == nil {
			handle(event)
		}
	}
}

// OfficeView is the sole binding available to the detached window. It cannot
// access providers, projects, terminals, conversations or application storage.
type OfficeView struct {
	mu       sync.Mutex
	ctx      context.Context
	state    officeState
	loaded   chan struct{}
	initOnce sync.Once
	output   *json.Encoder
}

func (v *OfficeView) startup(ctx context.Context) {
	v.ctx = ctx
	go func() {
		scanOfficeMessages[officeState](os.Stdin, func(state officeState) {
			v.mu.Lock()
			themeChanged := v.state.Theme != state.Theme
			v.state = state
			v.initOnce.Do(func() { close(v.loaded) })
			v.mu.Unlock()

			if themeChanged {
				setNativeWindowTheme(state.Theme)
			}

			wailsruntime.EventsEmit(ctx, officeStateTopic, state)
		})

		wailsruntime.Quit(ctx)
	}()
}

func (v *OfficeView) Initial() (officeState, error) {
	select {
	case <-v.loaded:
	case <-time.After(5 * time.Second):
		return officeState{}, errors.New("could not load office state")
	}

	v.mu.Lock()
	defer v.mu.Unlock()

	return v.state, nil
}

func (v *OfficeView) Relay(event officeEvent) {
	switch event.Type {
	case "ready", "select", "arrived":
	default:
		return
	}

	v.mu.Lock()
	err := v.output.Encode(event)
	v.mu.Unlock()

	if err != nil {
		wailsruntime.Quit(v.ctx)
	}
}

func (v *OfficeView) Close() {
	wailsruntime.Quit(v.ctx)
}

func newOfficeView() *OfficeView {
	return &OfficeView{loaded: make(chan struct{}), output: json.NewEncoder(os.Stdout)}
}

func officeWindowHasPipe(pipe *os.File) bool {
	if pipe == nil {
		return false
	}

	info, err := pipe.Stat()
	return err == nil && info.Mode()&os.ModeNamedPipe != 0
}
