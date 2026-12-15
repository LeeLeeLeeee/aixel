extends SceneTree

const BakedEffects = preload("res://addons/workbench_play/baked_effects.gd")
const Core = preload("res://addons/workbench_play/combat.gd")

class Attacker extends Node2D:
	func get_baked_anchor(_attach: String, _event: Dictionary, _cast: Dictionary) -> Variant:
		return Vector2(100, 100)

	func get_attacker_z_index() -> int:
		return 0

func _initialize() -> void:
	call_deferred("_run")

func _run() -> void:
	var input: Dictionary = JSON.parse_string(FileAccess.get_file_as_string(OS.get_cmdline_user_args()[0]))
	var viewport := SubViewport.new()
	viewport.size = Vector2i(128, 128)
	viewport.transparent_bg = true
	viewport.render_target_update_mode = SubViewport.UPDATE_ALWAYS
	root.add_child(viewport)
	var core = Core.new(null, {"view": "top"})
	var runs: Array = []
	for run in input.runs:
		var attacker := Attacker.new()
		viewport.add_child(attacker)
		var baked = BakedEffects.new()
		var cast := {"id": 1, "done": false, "ready": false}
		var projectile: bool = run.get("projectile", false)
		var direction := {"x": 0, "y": 1} if projectile else {"x": 1, "y": 0}
		var event := {"time": 0, "seq": 0, "kind": "cast", "castId": 1, "direction": direction}
		baked.request(run.effect, "projectile" if projectile else "attacker", Vector2.ZERO, event, cast, 1.0, false, projectile)
		var times: Array = []
		for time in run.times:
			cast.done = int(time) >= 2000
			cast.ready = cast.done
			baked.step(attacker, core, int(time), [])
			var positions := {}
			var foreground: Sprite2D = null
			for entry in baked._layers:
				if not entry.has("sprite"): continue
				var sprite: Sprite2D = entry.sprite
				positions[entry.data.layer.id] = [sprite.global_position.x, sprite.global_position.y]
				if entry.data.layer.id == "lines": foreground = sprite
			var pixel := Vector2i(100, 110) if projectile else Vector2i(104, 98)
			await RenderingServer.frame_post_draw
			var composite := viewport.get_texture().get_image().get_pixelv(pixel).to_html()
			var under := ""
			if foreground != null:
				foreground.hide()
				await RenderingServer.frame_post_draw
				under = viewport.get_texture().get_image().get_pixelv(pixel).to_html()
				foreground.show()
			times.append({"positions": positions, "pixel": composite, "under": under})
		runs.append(times)
		baked.clear()
		attacker.queue_free()
		await process_frame
	print(JSON.stringify({"runs": runs}))
	quit()
