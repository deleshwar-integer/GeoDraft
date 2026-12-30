"""Normalize property/site addresses independently of parcel IDs and owner mailing addresses."""
import re

_EMPTY = {"", "null", "none", "<null>", "n/a", "na", "unknown", "no address", "vacant"}
_NUMBER = re.compile(r"^([NSEW]?\d+[A-Za-z]?(?:-\d+[A-Za-z]?)?(?:\s+\d+/\d+)?)(?=\s|$)", re.I)


def text(value):
    if value is None or isinstance(value, (dict, list, bool)):
        return ""
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    result = " ".join(str(value).split())
    if result.lower() in _EMPTY or result.lower() == "nan":
        return ""
    return result


def property_address(address=None, number=None):
    address = text(address)
    number = text(number)
    origin = "source_field" if number and number != "0" else ""
    if not origin:
        match = _NUMBER.match(address)
        number = match.group(1) if match and match.group(1) != "0" else ""
        origin = "parsed_site_address" if number else ""
    return {"address": address, "house_number": number, "address_kind": "property_site",
            "address_status": "available" if address or number else "unavailable", "house_number_source": origin}
