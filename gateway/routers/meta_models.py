"""Helpers shared by the help assistant router."""


def sanitize_model_output(data):
    """Remove private reasoning fields from standard completion responses."""
    if not isinstance(data, dict):
        return data
    choices = data.get("choices")
    if isinstance(choices, list):
        for choice in choices:
            if not isinstance(choice, dict):
                continue
            for part_name in ("message", "delta"):
                part = choice.get(part_name)
                if isinstance(part, dict):
                    part.pop("reasoning_content", None)
                    part.pop("reasoning", None)
    return data
