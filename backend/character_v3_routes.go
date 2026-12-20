package main

import (
	"github.com/gin-gonic/gin"
	"os"
)

// registerCharacterV3Routes keeps the complete CharacterV3 surface behind one
// strict authentication boundary. Do not move individual routes to the
// prototype AuthMiddleware group: an absent JWT must never resolve to `public`.
func registerCharacterV3Routes(
	api *gin.RouterGroup,
	authService *AuthService,
	controller *CharacterV3Controller,
) {
	routes := api.Group("/characters-v3")
	routes.Use(StrictAuthMiddleware(authService))
	routes.GET("/equipment-authority", func(c *gin.Context) {
		c.JSON(200, gin.H{"enabled": os.Getenv("RULES_EQUIPMENT_INTENT_ENABLED") == "1"})
	})
	routes.POST("", controller.CreateCharacterV3)
	routes.GET("", controller.GetCharactersV3)
	routes.POST(
		"/runtime-commands",
		JSONBodyLimitMiddleware(maxCharacterRuntimeCommandBodyBytes),
		RequestBodyLimitMiddleware(maxCharacterRuntimeCommandBodyBytes),
		controller.PostCharacterRuntimeCommand,
	)
	routes.GET("/:id", controller.GetCharacterV3)
	routes.PUT("/:id", controller.UpdateCharacterV3)
	routes.DELETE("/:id", controller.DeleteCharacterV3)
	routes.GET("/:id/events", controller.GetCharacterEvents)
	routes.POST(
		"/:id/events",
		JSONBodyLimitMiddleware(maxCharacterEventBatchBodyBytes),
		RequestBodyLimitMiddleware(maxCharacterEventBatchBodyBytes),
		controller.PostCharacterEvents,
	)
	routes.PATCH("/:id/runtime", controller.PatchCharacterRuntime)
	routes.POST("/:id/item-sales", JSONBodyLimitMiddleware(16384), RequestBodyLimitMiddleware(16384), controller.SellCharacterItem)
	routes.POST("/:id/inventory-moves", JSONBodyLimitMiddleware(16384), RequestBodyLimitMiddleware(16384), controller.MoveInventoryBatch)
	routes.POST("/:id/equipment-commands", JSONBodyLimitMiddleware(4096), RequestBodyLimitMiddleware(4096), controller.PostCharacterEquipmentIntent)
}
