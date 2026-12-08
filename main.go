package main

import (
	"embed"
	"log"
	"os"

	kitui "github.com/kskarthik/kit-ui/pkg"
)

//go:embed ui/*
var embeddedUI embed.FS

func main() {
	cfg := kitui.ParseCLI(os.Args[1:])
	if err := kitui.Run(cfg, embeddedUI); err != nil {
		log.Fatalf("Server error: %v", err)
	}
}
