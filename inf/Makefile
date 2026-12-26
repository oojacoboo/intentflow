#!/usr/bin/make -f

SHELL := /bin/bash

# Test that we have the necessary binaries available
define checkExecutables
    $(foreach exec,$(1),\
		$(if $(shell command -v $(exec)),,$(error Unable to find `$(exec)` in your PATH)))
endef

test := $(call checkExecutables, docker)


# Note that all comments with two hashes(#) will be used for output with `make help`. Alignment is tricky!
.PHONY: help
help:
	@fgrep -h "##" $(MAKEFILE_LIST) | fgrep -v fgrep | sed -e 's/\\$$//' | sed -e 's/##//'

##
## IntentFlow infrastructure: Docker lifecycle and teardown make targets. Run `make help` to list targets.
##

##
## --- Lifecycle -----------------------------------------------------------
##

.PHONY: build-image
build-image:               ## Build the image every container runs
	@bin/compose build node


.PHONY: start
start:                     ## Start the example app's containers and wait until they answer
	@bin/start


.PHONY: stop
stop:                      ## Stop the containers of the example apps and the website
	@bin/compose --profile site --profile native stop


##
## --- Teardown ------------------------------------------------------------
##

# `--rmi all` covers only the images this compose file's services use, which is the one built here
.PHONY: clean
clean:                     ## Remove this project's containers, volumes, network and built image, and nothing else
	@bin/compose --profile '*' down --volumes --remove-orphans --rmi all
