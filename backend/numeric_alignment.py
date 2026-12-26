"""Bounded numeric sequence verification, not automatic scientific identity inference."""
import math


def match_numeric_sequence(reference, candidate, *, atol, rtol=0.0, allow_reverse=False):
    """Return a unique contiguous index map; never interpolate, drop or alter values.

    The caller must establish source/group meaning and justify tolerances. A
    numerical match alone does not establish sample identity or physical units.
    All possible positions (and requested orientations) are checked. Ambiguous
    or unsupported matches fail closed rather than choosing the nearest one.
    """
    def values(seq):
        if isinstance(seq, (str, bytes)):
            raise ValueError('Alignment requires one-dimensional numeric sequences')
        try:
            result = []
            for index, value in enumerate(seq):
                if index >= 100000:
                    raise ValueError('Sequence too long')
                if isinstance(value, bool):
                    raise ValueError('Boolean value is not a numeric measurement')
                result.append(float(value))
        except (TypeError, ValueError, OverflowError):
            raise ValueError('Alignment requires one-dimensional numeric sequences')
        if not all(math.isfinite(x) for x in result):
            raise ValueError('Alignment requires finite values; do not silently drop missing rows')
        return result
    ref, cand = values(reference), values(candidate)
    if not 3 <= len(cand) <= len(ref) <= 100000:
        raise ValueError('Alignment requires 3 or more candidate values and a reference at least as long, up to 100000 values')
    if isinstance(atol, bool) or isinstance(rtol, bool):
        raise ValueError('Alignment tolerances must be finite non-negative numbers')
    try:
        atol, rtol = float(atol), float(rtol)
    except (TypeError, ValueError):
        raise ValueError('Alignment tolerances must be finite non-negative numbers')
    if not math.isfinite(atol) or not math.isfinite(rtol) or min(atol, rtol) < 0:
        raise ValueError('Alignment tolerances must be finite non-negative numbers')
    if not isinstance(allow_reverse, bool):
        raise ValueError('allow_reverse must be a boolean')
    count = len(ref) - len(cand) + 1
    if count * len(cand) * (2 if allow_reverse else 1) > 2000000:
        raise ValueError('Alignment comparison budget exceeded; select smaller explicit sequences')
    matches = []
    for reverse in ([False, True] if allow_reverse else [False]):
        for start in range(count):
            indices = list(range(start, start + len(cand)))
            if reverse:
                indices.reverse()
            errors = [abs(value - ref[index]) for value, index in zip(cand, indices)]
            if all(error <= atol + rtol * abs(ref[index]) for error, index in zip(errors, indices)):
                matches.append({'reference_indices': indices, 'reversed': reverse,
                                'max_absolute_error': max(errors), 'matched_count': len(cand)})
                if len(matches) > 1:
                    raise ValueError('Ambiguous numeric sequence alignment: multiple mappings satisfy the stated tolerance')
    if not matches:
        raise ValueError('No numeric sequence alignment satisfies the stated tolerance; preserve unresolved sources separately')
    return {**matches[0], 'reference_count': len(ref), 'atol': atol, 'rtol': rtol,
            'unique': True, 'method': 'all contiguous positions checked; no interpolation or value changes',
            'limitation': 'Numeric agreement does not independently establish scientific identity or units'}
