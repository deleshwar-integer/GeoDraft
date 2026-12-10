"""Check saved model bounds and initial view for georeferenced exports."""
from io import StringIO

import ezdxf
import pytest

from engine.cad.drafting import fit_model_view


def test_model_view_round_trip_at_projected_coordinates():
    drawing = ezdxf.new("R2010", units=21)
    model = drawing.modelspace()
    model.add_line((1097000, 2097000), (1101000, 2100000))
    model.add_circle((1101000, 2100000), 100)
    fit_model_view(drawing, 50)

    stream = StringIO()
    drawing.write(stream)
    stream.seek(0)
    exported = ezdxf.read(stream)
    assert list(exported.header["$EXTMIN"]) == pytest.approx([1097000, 2097000, 0])
    assert list(exported.header["$EXTMAX"]) == pytest.approx([1101100, 2100100, 0])
    viewport = exported.viewports.get_config("*Active")[0].dxf
    assert list(viewport.center)[:2] == pytest.approx([1099050, 2098550])
    assert viewport.height > 4100
    assert exported.units == 21
