package main

import "gauas.local/clawen/internal/chatstore"

func (r *Runtime) ForkSession(input chatstore.ForkInput) (chatstore.Session, error) {
	service, err := r.ready()
	if err != nil {
		return chatstore.Session{}, err
	}
	return service.ForkSession(input)
}
